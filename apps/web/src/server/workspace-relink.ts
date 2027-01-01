import { and, asc, eq, gt, like } from "drizzle-orm";
import type { Database } from "./db";
import { schema } from "./db";
import { findWorkspaceStub } from "./workspaces";

// A workspace's object keeps its slug for the links in digests, pushes and webhook payloads. A
// rename tells it at once; one that fails is noted here, and the daily run tells it again.

/** What the name of a noted rename starts with in `job_run`; the workspace id follows. */
const NOTE = "relink:";

/** How many noted renames one daily run repeats. */
const RETRIES_PER_RUN = 10;

/**
 * Only notes from the last two days are repeated, so renames missed before notes were kept are
 * left as they are; the next socket connection to such a workspace sets its link.
 */
const NOTE_LIFETIME_MS = 2 * 24 * 60 * 60 * 1000;

/** Tells a renamed workspace's object its new slug. One that fails is noted for the daily run. */
export async function relinkWorkspace(
	db: Database,
	workspaceId: string,
	slug: string,
): Promise<void> {
	try {
		await (await findWorkspaceStub(db, workspaceId)).relink(slug);
	} catch (error) {
		const failed = { lastRunAt: Date.now(), ok: false };
		await db
			.insert(schema.jobRun)
			.values({ name: `${NOTE}${workspaceId}`, ...failed })
			.onConflictDoUpdate({ target: schema.jobRun.name, set: failed })
			.run()
			.catch(() => {
				console.error("workspace rename: a link that failed could not be noted");
			});
		throw error;
	}
}

/**
 * From the daily run: tells each workspace with a noted rename the slug D1 has for it now, those
 * noted longest ago first. A deleted workspace is not reached, as reaching its object would make it
 * again. One that fails leaves the others their turn, then fails the run's step.
 */
export async function retryRelinks(db: Database, now = Date.now()): Promise<void> {
	const { jobRun, organization } = schema;
	const notes = await db
		.select({ name: jobRun.name, lastRunAt: jobRun.lastRunAt })
		.from(jobRun)
		.where(and(like(jobRun.name, `${NOTE}%`), gt(jobRun.lastRunAt, now - NOTE_LIFETIME_MS)))
		.orderBy(asc(jobRun.lastRunAt))
		.limit(RETRIES_PER_RUN)
		.all();
	let failed = 0;
	for (const { name, lastRunAt } of notes) {
		const workspaceId = name.slice(NOTE.length);
		try {
			const workspace = await db
				.select({ slug: organization.slug })
				.from(organization)
				.where(eq(organization.id, workspaceId))
				.get();
			if (workspace) await relinkWorkspace(db, workspaceId, workspace.slug);
			// As read: a rename that failed meanwhile has noted itself again.
			await db
				.delete(jobRun)
				.where(and(eq(jobRun.name, name), eq(jobRun.lastRunAt, lastRunAt)))
				.run();
		} catch (error) {
			console.error(`workspace rename: workspace ${workspaceId} will be told again`, error);
			failed++;
		}
	}
	if (failed > 0) throw new Error(`${failed} renamed workspaces did not get their new link`);
}
