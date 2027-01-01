import { and, eq, gt } from "drizzle-orm";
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

/**
 * How long a note of a failing alarm step counts: twice the longest pause between two tries, and
 * an hour. A step that still fails writes it again, and one nobody runs again ages out.
 */
export const ALARM_NOTE_MS = 13 * 60 * 60 * 1000;

/** The `job_run` row that says the request form's robot check is set up wrong. */
const ROBOT_CHECK = "request-form-check";
/** The one that says the push key cannot be read, so push is off. */
const PUSH_KEY = "push-key";
/** The one that says an email was not sent, for a reason other than its address. */
const EMAIL = "email";

/** How long such a note counts without another try that fails the same way. */
export const ROBOT_CHECK_NOTE_MS = 24 * 60 * 60 * 1000;

/**
 * How long a failed email shows once another went out. The next one often does a moment later, before
 * anybody who reads the health page every few minutes could have seen that the first was lost.
 */
export const EMAIL_SHOWN_MS = 15 * 60 * 1000;

/**
 * Notes that Turnstile refused the deployment's secret, or, once it checks a token again, takes
 * the note away. A note that cannot be kept never stops the request.
 */
export async function noteRobotCheck(db: Database, works: boolean): Promise<void> {
	try {
		if (works) await forgetFailed(db, ROBOT_CHECK);
		else await keepFailed(db, ROBOT_CHECK);
	} catch {
		console.error("intake form: the state of the robot check could not be kept");
	}
}

/** Notes that `PUSH_VAPID_KEY` is set and cannot be read, or takes the note away once it can. */
export async function notePushKey(db: Database, works: boolean): Promise<void> {
	try {
		if (works) await forgetFailed(db, PUSH_KEY);
		else await keepFailed(db, PUSH_KEY);
	} catch {
		console.error("push: the state of the key could not be kept");
	}
}

/**
 * Notes that an email could not be sent, or that one was. Sending writes only after a failure, and
 * keeps when that was (see {@link EMAIL_SHOWN_MS}). A note that cannot be kept never stops the email.
 */
export async function noteEmail(db: Database, works: boolean): Promise<void> {
	const { jobRun } = schema;
	try {
		if (!works) await keepFailed(db, EMAIL);
		else {
			await db
				.update(jobRun)
				.set({ ok: true })
				.where(and(eq(jobRun.name, EMAIL), eq(jobRun.ok, false)))
				.run();
		}
	} catch {
		console.error("email: the state of sending could not be kept");
	}
}

async function keepFailed(db: Database, name: string): Promise<void> {
	const failed = { lastRunAt: Date.now(), ok: false };
	await db
		.insert(schema.jobRun)
		.values({ name, ...failed })
		.onConflictDoUpdate({ target: schema.jobRun.name, set: failed })
		.run();
}

async function forgetFailed(db: Database, name: string): Promise<void> {
	await db.delete(schema.jobRun).where(eq(schema.jobRun.name, name)).run();
}

export type JobHealth = {
	name: DailyStep | "workspace-alarm" | typeof ROBOT_CHECK | typeof PUSH_KEY | typeof EMAIL;
	ageMinutes: number | null;
	state: "ok" | "late" | "failed";
};

/**
 * Each step's age and state: failed when its last run failed, late when it never ran or is older than
 * the cron's interval plus an hour, or twice the interval plus 15 minutes where that is sooner. The
 * first keeps a failed run that could not be recorded from reading ok for two days. After them, one
 * entry for all workspaces' alarms: failed while a step of one is noted as failing. The request
 * form's robot check, the push key and email have an entry only while they are noted as failing. Null
 * when the database cannot be read.
 */
export async function jobsHealth(
	db: Database,
	steps: readonly DailyStep[],
	intervalMinutes: number,
	now = Date.now(),
	/** What this server does not offer now: a fault noted while it did is no fault any more. */
	off: readonly string[] = [],
): Promise<{ ok: boolean; jobs: JobHealth[] } | null> {
	let rows: Array<{ name: string; lastRunAt: number; ok: boolean }>;
	let notes: Array<{ failedAt: number }>;
	try {
		rows = await db.select().from(schema.jobRun).all();
		notes = await db
			.select({ failedAt: schema.alarmFailure.failedAt })
			.from(schema.alarmFailure)
			.where(gt(schema.alarmFailure.failedAt, now - ALARM_NOTE_MS))
			.all();
	} catch {
		return null;
	}
	const byName = new Map(rows.map((row) => [row.name, row]));
	const lateAfter = Math.min(2 * intervalMinutes + 15, intervalMinutes + 60);
	const jobs: JobHealth[] = steps.map((name): JobHealth => {
		const row = byName.get(name);
		const ageMinutes = row ? Math.max(0, Math.floor((now - row.lastRunAt) / 60_000)) : null;
		const state =
			row && !row.ok ? "failed" : ageMinutes === null || ageMinutes > lateAfter ? "late" : "ok";
		return { name, ageMinutes, state };
	});
	const newest = notes.reduce((last, note) => Math.max(last, note.failedAt), 0);
	jobs.push({
		name: "workspace-alarm",
		ageMinutes: newest ? Math.max(0, Math.floor((now - newest) / 60_000)) : null,
		state: newest ? "failed" : "ok",
	});
	for (const name of [ROBOT_CHECK, PUSH_KEY, EMAIL] as const) {
		const note = byName.get(name);
		if (off.includes(name)) continue;
		if (!note || note.lastRunAt <= now - (note.ok ? EMAIL_SHOWN_MS : ROBOT_CHECK_NOTE_MS)) continue;
		const ageMinutes = Math.max(0, Math.floor((now - note.lastRunAt) / 60_000));
		jobs.push({ name, ageMinutes, state: "failed" });
	}
	return { ok: jobs.every((job) => job.state === "ok"), jobs };
}

/** GET /health/jobs: public, no cookies, cached for a minute; 503 with an empty list without a database. */
export async function handleJobsHealth(
	db: Database,
	demo: boolean,
	offers: { email: boolean; push: boolean } = { email: true, push: !demo },
): Promise<Response> {
	const steps = demo ? DAILY_STEPS : DAILY_STEPS.filter((step) => step !== "demo-cleanup");
	const health = await jobsHealth(db, steps, demo ? 10 : 24 * 60, Date.now(), [
		...(offers.email ? [] : [EMAIL]),
		...(offers.push ? [] : [PUSH_KEY]),
	]);
	const body = health ?? { ok: false, jobs: [] };
	return Response.json(body, {
		status: body.ok ? 200 : 503,
		headers: { "cache-control": "public, max-age=60" },
	});
}
