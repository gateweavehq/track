import { and, asc, eq, exists, isNotNull, lt, sql } from "drizzle-orm";
import type { Database } from "./db";
import { schema } from "./db";
import { destroyWorkspace } from "./workspaces";

// "Deleting a workspace" in docs/architecture.md.

/**
 * How many deletions one daily run finishes. Each takes about seven subrequests (its rows, the
 * object, an old copy, a page of files), and a Worker on the Free plan makes 50 a run, shared with
 * the rest of its work. Notes are rare: the request finishes nearly every deletion itself. One
 * that fails goes to the back, so the others still get a turn.
 */
const DELETIONS_PER_RUN = 2;
/** A deletion still failing this long after it was asked for fails the step on every run. */
const STUCK_AFTER_MS = 24 * 60 * 60 * 1000;

const { workspaceDeletion, organization } = schema;

// The note itself is written with the deletion, by `beforeDeleteOrganization` in auth/config.ts.

/** A note named a workspace that exists. The note is gone, so there is nothing left to do. */
class WorkspaceStillThere extends Error {
	override name = "WorkspaceStillThere";
}

/**
 * Deletes what a deleted workspace left: its object, an old copy and its files, then its note.
 * One that fails stays noted, goes to the back, and the daily run tries it again. A workspace whose
 * row is still there is never touched: its row is what says it exists, so a note that says
 * otherwise is wrong, and goes.
 */
export async function finishWorkspaceDeletion(db: Database, workspaceId: string): Promise<void> {
	const live = await db
		.select({ id: organization.id })
		.from(organization)
		.where(eq(organization.id, workspaceId))
		.get();
	if (live) {
		// Only while the row is still there: were the workspace deleted since, the note is its own.
		await db
			.delete(workspaceDeletion)
			.where(
				and(
					eq(workspaceDeletion.workspaceId, workspaceId),
					exists(
						db
							.select({ id: organization.id })
							.from(organization)
							.where(eq(organization.id, workspaceId)),
					),
				),
			)
			.run();
		throw new WorkspaceStillThere(
			"the workspace is still there, so its note went and nothing was deleted",
		);
	}
	try {
		await destroyWorkspace(db, workspaceId);
	} catch (error) {
		// The failure that matters is the one above, even when this can't be noted either.
		await db
			.update(workspaceDeletion)
			.set({ lastTriedAt: Date.now() })
			.where(eq(workspaceDeletion.workspaceId, workspaceId))
			.run()
			.catch(() => {});
		throw error;
	}
}

/**
 * From the daily run: notes the deletions nothing noted, then finishes a few. A location row whose
 * workspace is gone is one: deleted before these notes, deleted by hand, or noted by a move that
 * ran into the deletion. Location rows are written only for workspaces that exist. Only ids reach
 * the log. One that fails leaves the others their turn, then fails the run's step.
 */
export async function retryWorkspaceDeletions(db: Database): Promise<void> {
	await db
		.insert(workspaceDeletion)
		.select(sql`
			SELECT workspace_id, ${Date.now()}, NULL FROM workspace_location
			WHERE NOT EXISTS (SELECT 1 FROM organization WHERE organization.id = workspace_location.workspace_id)
		`)
		.onConflictDoNothing()
		.run();
	const due = await db
		.select({ workspaceId: workspaceDeletion.workspaceId })
		.from(workspaceDeletion)
		.orderBy(asc(workspaceDeletion.lastTriedAt), asc(workspaceDeletion.deletedAt))
		.limit(DELETIONS_PER_RUN)
		.all();
	let failed = 0;
	for (const { workspaceId } of due) {
		try {
			await finishWorkspaceDeletion(db, workspaceId);
			console.log(`deletion: workspace ${workspaceId} is deleted`);
		} catch (error) {
			console.error(`deletion: workspace ${workspaceId} will be tried again`, error);
			if (!(error instanceof WorkspaceStillThere)) failed++;
		}
	}
	// Also one this run had no turn for, so the step does not flip between days.
	const stuck = await db.$count(
		workspaceDeletion,
		and(
			lt(workspaceDeletion.deletedAt, Date.now() - STUCK_AFTER_MS),
			isNotNull(workspaceDeletion.lastTriedAt),
		),
	);
	if (failed + stuck > 0) {
		throw new Error(`${failed} of ${due.length} deletions failed, ${stuck} for over a day`);
	}
}
