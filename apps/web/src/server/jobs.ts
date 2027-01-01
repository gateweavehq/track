import type { Database } from "./db";
import * as schema from "./db/schema";

/** The daily cron's steps, in the order they run. Each has its own catch. */
export const DAILY_STEPS = [
	"demo-cleanup",
	"erasures",
	"connections",
	"prune",
	"workspace-deletions",
	"moves",
] as const;
export type DailyStep = (typeof DAILY_STEPS)[number];

/**
 * Runs one step of the daily cron and keeps its last run. A step that throws is logged by name, never
 * with its data, and does not stop the steps after it.
 */
export async function runDailyStep(
	db: Database,
	name: DailyStep,
	work: () => Promise<void>,
): Promise<boolean> {
	let ok = true;
	try {
		await work();
	} catch (error) {
		ok = false;
		console.error(`cron: step ${name} failed`, {
			kind: error instanceof Error ? error.name : typeof error,
		});
	}
	try {
		await db
			.insert(schema.jobRun)
			.values({ name, lastRunAt: Date.now(), ok })
			.onConflictDoUpdate({ target: schema.jobRun.name, set: { lastRunAt: Date.now(), ok } })
			.run();
	} catch {
		console.error(`cron: the last run of ${name} could not be kept`);
	}
	return ok;
}

export type JobHealth = {
	name: DailyStep;
	ageMinutes: number | null;
	state: "ok" | "late" | "failed";
};

/**
 * Each step's age and state: failed when its last run failed, late when it never ran or is older than
 * twice the cron's interval plus 15 minutes. Null when the database cannot be read.
 */
export async function jobsHealth(
	db: Database,
	steps: readonly DailyStep[],
	intervalMinutes: number,
	now = Date.now(),
): Promise<{ ok: boolean; jobs: JobHealth[] } | null> {
	let rows: Array<{ name: string; lastRunAt: number; ok: boolean }>;
	try {
		rows = await db.select().from(schema.jobRun).all();
	} catch {
		return null;
	}
	const byName = new Map(rows.map((row) => [row.name, row]));
	const jobs = steps.map((name): JobHealth => {
		const row = byName.get(name);
		const ageMinutes = row ? Math.max(0, Math.floor((now - row.lastRunAt) / 60_000)) : null;
		const state =
			row && !row.ok
				? "failed"
				: ageMinutes === null || ageMinutes > 2 * intervalMinutes + 15
					? "late"
					: "ok";
		return { name, ageMinutes, state };
	});
	return { ok: jobs.every((job) => job.state === "ok"), jobs };
}

/** GET /health/jobs: public, no cookies, cached for a minute; 503 with an empty list without a database. */
export async function handleJobsHealth(db: Database, demo: boolean): Promise<Response> {
	const steps = demo ? DAILY_STEPS : DAILY_STEPS.filter((step) => step !== "demo-cleanup");
	const health = await jobsHealth(db, steps, demo ? 10 : 24 * 60);
	const body = health ?? { ok: false, jobs: [] };
	return Response.json(body, {
		status: body.ok ? 200 : 503,
		headers: { "cache-control": "public, max-age=60" },
	});
}
