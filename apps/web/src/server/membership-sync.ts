import { and, asc, eq, inArray, like, notExists, sql } from "drizzle-orm";
import type { Database } from "./db";
import { schema } from "./db";
import { syncMembership } from "./workspaces";

// "The DO keeps a replica of membership" in docs/architecture.md.

/** What the name of a noted push starts with in `job_run`; the workspace and the user follow. */
const NOTE = "membership:";

/** How many noted pushes one daily run repeats. Each takes about five subrequests. */
const RETRIES_PER_RUN = 10;
/** How many people who left are checked besides, however many there are. */
const CHECKS_PER_RUN = 5;

interface Push {
	workspaceId: string;
	userId: string;
}

const nameOf = ({ workspaceId, userId }: Push) => `${NOTE}${workspaceId}:${userId}`;

function pushOf(name: string): Push {
	const ids = name.slice(NOTE.length);
	const end = ids.indexOf(":");
	return { workspaceId: ids.slice(0, end), userId: ids.slice(end + 1) };
}

/** Pushes one membership to its workspace. One that fails is noted for the daily run. */
export async function pushMembership(
	db: Database,
	workspaceId: string,
	userId: string,
): Promise<void> {
	try {
		await syncMembership(db, workspaceId, userId);
	} catch (error) {
		// The push's own failure is the one to tell, even when this can't be noted either.
		await note(db, { workspaceId, userId }).catch(() => {
			console.error("membership: a push that failed could not be noted");
		});
		throw error;
	}
}

async function note(db: Database, push: Push): Promise<void> {
	const failed = { lastRunAt: Date.now(), ok: false };
	await db
		.insert(schema.jobRun)
		.values({ name: nameOf(push), ...failed })
		.onConflictDoUpdate({ target: schema.jobRun.name, set: failed })
		.run();
}

/**
 * From the daily run: repeats the pushes that failed, those tried longest ago first, until each has
 * arrived. It also tells a few workspaces again of someone who left, picked at random, for a push
 * that ended before it could be noted. Each push sends what D1 says now, so someone who has joined
 * again since stays a member. Only ids reach the log. One that fails leaves the others their turn,
 * then fails the run's step.
 */
export async function retryMemberships(db: Database): Promise<void> {
	const { formerMember, jobRun, member, organization } = schema;
	const notes = await db
		.select({ name: jobRun.name, lastRunAt: jobRun.lastRunAt })
		.from(jobRun)
		.where(like(jobRun.name, `${NOTE}%`))
		.orderBy(asc(jobRun.lastRunAt))
		.limit(RETRIES_PER_RUN)
		.all();
	const left = await db
		.select({ workspaceId: formerMember.organizationId, userId: formerMember.userId })
		.from(formerMember)
		.where(
			notExists(
				db
					.select({ id: member.id })
					.from(member)
					.where(
						and(
							eq(member.organizationId, formerMember.organizationId),
							eq(member.userId, formerMember.userId),
						),
					),
			),
		)
		.orderBy(sql`random()`)
		.limit(CHECKS_PER_RUN)
		.all();
	// A deleted workspace is not told anything: reaching its object would make it again.
	const noted = notes.map((row) => ({ ...row, ...pushOf(row.name) }));
	const there = new Set(
		noted.length === 0
			? []
			: (
					await db
						.select({ id: organization.id })
						.from(organization)
						.where(
							inArray(
								organization.id,
								noted.map((push) => push.workspaceId),
							),
						)
						.all()
				).map((row) => row.id),
	);

	let failed = 0;
	for (const { name, lastRunAt, workspaceId, userId } of noted) {
		try {
			if (there.has(workspaceId)) await pushMembership(db, workspaceId, userId);
			// As read: a push that failed meanwhile has a note of its own.
			await db
				.delete(jobRun)
				.where(and(eq(jobRun.name, name), eq(jobRun.lastRunAt, lastRunAt)))
				.run();
		} catch (error) {
			console.error(`membership: workspace ${workspaceId} will be told again`, error);
			failed++;
		}
	}
	const repeated = new Set(notes.map((row) => row.name));
	for (const push of left) {
		if (repeated.has(nameOf(push))) continue;
		try {
			await pushMembership(db, push.workspaceId, push.userId);
		} catch (error) {
			console.error(`membership: workspace ${push.workspaceId} will be told again`, error);
			failed++;
		}
	}
	if (failed > 0) throw new Error(`${failed} memberships did not reach their workspace`);
}
