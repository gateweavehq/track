import { and, asc, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "./db";
import { schema } from "./db";
import { findWorkspaceStub } from "./workspaces";

// "Deleting an account" in docs/architecture.md.

/**
 * How many workspaces one cron run asks. A Worker on the Free plan makes 50 subrequests at most, and
 * each of these takes two. One that fails goes to the back, so a run of them that keep failing does
 * not keep the rest from a turn.
 */
const RETRIES_PER_RUN = 20;

interface Erasure {
	userId: string;
	organizationId: string;
}

/**
 * Asks each workspace to forget the person. A row goes only once its workspace has answered, so one
 * that could not be reached is asked again by the daily cron. Only ids reach the log. Returns how
 * many failed without the time of it being kept: nothing shows that those were tried.
 */
async function forget(db: Database, erasures: Erasure[]): Promise<number> {
	let noted = 0;
	const results = await Promise.allSettled(
		erasures.map(async ({ userId, organizationId }) => {
			const row = and(
				eq(schema.pendingErasure.userId, userId),
				eq(schema.pendingErasure.organizationId, organizationId),
			);
			try {
				await (await findWorkspaceStub(db, organizationId)).forgetPerson(userId);
			} catch (error) {
				await db.update(schema.pendingErasure).set({ lastTriedAt: Date.now() }).where(row).run();
				noted++;
				throw error;
			}
			await db.delete(schema.pendingErasure).where(row).run();
		}),
	);
	const failed = results.filter((result) => result.status === "rejected").length;
	if (failed > 0) {
		console.error(`erasure: ${failed} of ${erasures.length} workspaces will be asked again`);
	}
	return failed - noted;
}

/** Right after an account is deleted: the workspaces it left behind. */
export async function forgetInWorkspaces(db: Database, userId: string): Promise<void> {
	const erasures = await db
		.select({
			userId: schema.pendingErasure.userId,
			organizationId: schema.pendingErasure.organizationId,
		})
		.from(schema.pendingErasure)
		.where(eq(schema.pendingErasure.userId, userId))
		.all();
	await forget(db, erasures);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether an erasure may be asked now. One that failed waits as long as it has been failing, at least
 * a day and at most a week, so one that keeps failing is asked less and less often.
 */
function isDue(now: number) {
	const { createdAt, lastTriedAt } = schema.pendingErasure;
	return or(
		isNull(lastTriedAt),
		sql`${now} - ${lastTriedAt} >= min(${7 * DAY_MS}, max(${DAY_MS}, ${lastTriedAt} - ${createdAt}))`,
	);
}

/**
 * An erasure that still fails a day after it began, or whose failure could not be kept: the server
 * has no one to tell, so the cron step fails.
 */
export class ErasuresFailing extends Error {
	override name = "ErasuresFailing";
}

/**
 * From the daily cron: whatever is still waiting and whose pause is over. This server has no notice to
 * its owner, so an erasure still failing a day after it began makes this step fail: GET /health/jobs
 * then shows `erasures` as failed, and the pending_erasure row stays until it goes through.
 */
export async function retryErasures(db: Database, now = Date.now()): Promise<void> {
	// Chosen before the limit, so those in their pause cannot hide one that is due.
	const due = await db
		.select({
			userId: schema.pendingErasure.userId,
			organizationId: schema.pendingErasure.organizationId,
		})
		.from(schema.pendingErasure)
		.where(isDue(now))
		.orderBy(asc(schema.pendingErasure.lastTriedAt), asc(schema.pendingErasure.createdAt))
		.limit(RETRIES_PER_RUN)
		.all();
	if ((await forget(db, due)) > 0) {
		throw new ErasuresFailing("An erasure failed and the time of it could not be kept");
	}
	const [stuck] = await db
		.select({ userId: schema.pendingErasure.userId })
		.from(schema.pendingErasure)
		.where(
			and(
				isNotNull(schema.pendingErasure.lastTriedAt),
				lt(schema.pendingErasure.createdAt, now - DAY_MS),
			),
		)
		.limit(1)
		.all();
	if (stuck) throw new ErasuresFailing("An erasure has kept failing for more than a day");
}
