import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createDb, type Database, schema } from "./db";

// One daily step that threw skipped the ones after it, and an erasure that kept failing was asked
// again every day and told nobody. Real D1, with a stand-in for the workspace objects.
const { forgetPerson } = vi.hoisted(() => ({
	forgetPerson: vi.fn<(userId: string) => Promise<void>>(),
}));
vi.mock("./workspaces", () => ({ findWorkspaceStub: async () => ({ forgetPerson }) }));
vi.mock("cloudflare:workers", () => ({ env: {} }));

const {
	DAILY_STEPS,
	EMAIL_SHOWN_MS,
	handleJobsHealth,
	jobsHealth,
	noteEmail,
	notePushKey,
	ROBOT_CHECK_NOTE_MS,
	runDailyStep,
} = await import("./jobs");
const { ErasuresFailing, forgetInWorkspaces, retryErasures } = await import("./erasure");

let mf: Miniflare;
let db: Database;
const DAY = 24 * 60 * 60 * 1000;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "jobs-test" },
		}),
	);
	const d1 = await mf.getD1Database("DB");
	const migrations = resolve(import.meta.dirname, "../../migrations");
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		const statements = readFileSync(join(migrations, file), "utf8")
			.split("--> statement-breakpoint")
			.map((statement) => statement.trim())
			.filter(Boolean);
		await d1.batch(statements.map((statement) => d1.prepare(statement)));
	}
	db = createDb(d1 as unknown as D1Database);
});

afterAll(async () => {
	await mf?.dispose();
});

beforeEach(async () => {
	vi.resetAllMocks();
	vi.spyOn(console, "error").mockImplementation(() => {});
	await db.delete(schema.jobRun).run();
	await db.delete(schema.pendingErasure).run();
	await db.delete(schema.organization).run();
	await db
		.insert(schema.organization)
		.values({ id: "org-1", name: "Acme", slug: "acme", createdAt: new Date(0) })
		.run();
});

it("a step that throws is kept as failed and leaves the next step to run", async () => {
	const ran: string[] = [];
	expect(
		await runDailyStep(db, "prune", async () => {
			ran.push("prune");
			throw new Error("a bad row");
		}),
	).toBe(false);
	expect(
		await runDailyStep(db, "workspace-deletions", async () => {
			ran.push("workspace-deletions");
		}),
	).toBe(true);
	expect(ran).toEqual(["prune", "workspace-deletions"]);
	const rows = Object.fromEntries(
		(await db.select().from(schema.jobRun).all()).map((row) => [row.name, row.ok]),
	);
	expect(rows).toEqual({ prune: false, "workspace-deletions": true });
});

it("health: late when never run or past twice the interval plus 15 minutes, failed when the last run failed", async () => {
	const now = Date.now();
	await db
		.insert(schema.jobRun)
		.values([
			{ name: "erasures", lastRunAt: now - 60 * 60_000, ok: true },
			{ name: "connections", lastRunAt: now - (2 * 1440 + 16) * 60_000, ok: true },
			{ name: "prune", lastRunAt: now - 5 * 60_000, ok: false },
		])
		.run();
	const health = await jobsHealth(
		db,
		DAILY_STEPS.filter((step) => step !== "demo-cleanup"),
		1440,
		now,
	);
	expect(health?.ok).toBe(false);
	expect(Object.fromEntries(health!.jobs.map((job) => [job.name, job.state]))).toEqual({
		erasures: "ok",
		connections: "late",
		prune: "failed",
		"workspace-deletions": "late",
		moves: "late",
		"workspace-alarm": "ok",
	});
	expect(health!.jobs.find((job) => job.name === "erasures")?.ageMinutes).toBe(60);
});

it("shows an email that was not sent, still for a while after the next one went out", async () => {
	const entry = async (now = Date.now()) =>
		(await jobsHealth(db, [], 1440, now))?.jobs.find((job) => job.name === "email");
	// Nobody asked for an email yet, or all went out: nothing to say, and nothing written.
	await noteEmail(db, true);
	expect(await db.select().from(schema.jobRun).all()).toEqual([]);
	expect(await entry()).toBeUndefined();

	await noteEmail(db, false);
	expect(await entry()).toEqual({ name: "email", ageMinutes: 0, state: "failed" });
	expect((await entry(Date.now() + EMAIL_SHOWN_MS))?.state).toBe("failed");
	// With no email since, it is no longer news after a day.
	expect(await entry(Date.now() + ROBOT_CHECK_NOTE_MS + 1000)).toBeUndefined();

	await noteEmail(db, true);
	expect((await entry())?.state).toBe("failed");
	expect(await entry(Date.now() + EMAIL_SHOWN_MS)).toBeUndefined();
	// A new failure counts in full again.
	await noteEmail(db, false);
	expect((await entry(Date.now() + EMAIL_SHOWN_MS))?.state).toBe("failed");
});

it("shows a push key that cannot be read until one can", async () => {
	const entry = async () =>
		(await jobsHealth(db, [], 1440))?.jobs.find((job) => job.name === "push-key");
	expect(await entry()).toBeUndefined();
	await notePushKey(db, false);
	expect(await entry()).toEqual({ name: "push-key", ageMinutes: 0, state: "failed" });
	await notePushKey(db, true);
	expect(await entry()).toBeUndefined();
});

it("says nothing of email or push once the server no longer offers them", async () => {
	await noteEmail(db, false);
	await notePushKey(db, false);
	const names = async (offers: { email: boolean; push: boolean }) =>
		(
			(await (await handleJobsHealth(db, false, offers)).json()) as { jobs: { name: string }[] }
		).jobs
			.map((job) => job.name)
			.filter((name) => name === "email" || name === "push-key");
	expect(await names({ email: true, push: true })).toEqual(["push-key", "email"]);
	expect(await names({ email: false, push: false })).toEqual([]);
});

it("GET /health/jobs: 200 when all are ok, names and ages only, cached a minute; 503 without a database", async () => {
	for (const name of DAILY_STEPS) {
		await db.insert(schema.jobRun).values({ name, lastRunAt: Date.now(), ok: true }).run();
	}
	const res = await handleJobsHealth(db, false);
	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toBe("public, max-age=60");
	expect(res.headers.get("set-cookie")).toBeNull();
	const body = (await res.json()) as { ok: boolean; jobs: Array<Record<string, unknown>> };
	expect(body.ok).toBe(true);
	expect(body.jobs.map((job) => job.name)).not.toContain("demo-cleanup");
	expect(body.jobs.every((job) => Object.keys(job).sort().join() === "ageMinutes,name,state")).toBe(
		true,
	);

	const broken = {
		select: () => ({
			from: () => ({
				all: async () => {
					throw new Error("no database");
				},
			}),
		}),
	};
	const down = await handleJobsHealth(broken as unknown as Database, false);
	expect(down.status).toBe(503);
	expect(await down.json()).toEqual({ ok: false, jobs: [] });
});

it.each([
	["a day at least", 60_000, DAY],
	["as long as it has been failing", 3 * DAY, 3 * DAY],
	["a week at most", 30 * DAY, 7 * DAY],
])("an erasure that failed waits %s", async (_, lastTriedAt, pause) => {
	forgetPerson.mockResolvedValue(undefined);
	await db
		.insert(schema.pendingErasure)
		.values({ userId: "u-waits", organizationId: "org-1", createdAt: 0, lastTriedAt })
		.run();
	// Not asked a moment before its pause is over. By then it may have failed for more than a day.
	await retryErasures(db, lastTriedAt + pause - 1).catch(() => {});
	expect(forgetPerson).not.toHaveBeenCalled();
	await retryErasures(db, lastTriedAt + pause);
	expect(forgetPerson).toHaveBeenCalledWith("u-waits");
});

it("erasures in their pause do not hide one that is due, however many they are", async () => {
	const now = 100 * DAY;
	forgetPerson.mockResolvedValue(undefined);
	// Each was tried before the one that is due, and waits a week.
	for (let batch = 0; batch < 5; batch++) {
		const waiting = Array.from({ length: 20 }, (_, i) => ({
			userId: `u-waits-${batch}-${i}`,
			organizationId: "org-1",
			createdAt: 0,
			lastTriedAt: now - 3 * DAY,
		}));
		await db.insert(schema.pendingErasure).values(waiting).run();
	}
	await db
		.insert(schema.pendingErasure)
		.values({
			userId: "u-due",
			organizationId: "org-1",
			createdAt: now - 2 * DAY - 60_000,
			lastTriedAt: now - 2 * DAY,
		})
		.run();
	await expect(retryErasures(db, now)).rejects.toBeInstanceOf(ErasuresFailing);
	expect(forgetPerson.mock.calls).toEqual([["u-due"]]);
});

it("a young erasure that fails keeps the step fine, unless the time of it cannot be kept", async () => {
	forgetPerson.mockRejectedValue(new Error("unreachable"));
	const row = { userId: "u-young", organizationId: "org-1", createdAt: Date.now() };
	await db.insert(schema.pendingErasure).values(row).run();
	await retryErasures(db);
	const [kept] = await db.select().from(schema.pendingErasure).all();
	expect(kept?.lastTriedAt).toEqual(expect.any(Number));

	await db.update(schema.pendingErasure).set({ lastTriedAt: null }).run();
	const readOnly = Object.create(db, {
		update: {
			value: () => {
				throw new Error("no writes");
			},
		},
	}) as Database;
	await expect(retryErasures(readOnly)).rejects.toBeInstanceOf(ErasuresFailing);
	// Right after an account is deleted, nobody waits for the answer: it does not throw.
	await forgetInWorkspaces(readOnly, "u-young");
	expect(forgetPerson).toHaveBeenCalledTimes(3);
});

it("an erasure in its pause is not asked again; one past it is", async () => {
	const now = 10 * DAY;
	forgetPerson.mockRejectedValue(new Error("unreachable"));
	// Failing for 4 days, last tried a day ago: it waits 4 days.
	await db
		.insert(schema.pendingErasure)
		.values({
			userId: "u-waits",
			organizationId: "org-1",
			createdAt: now - 5 * DAY,
			lastTriedAt: now - DAY,
		})
		.run();
	await expect(retryErasures(db, now)).rejects.toBeInstanceOf(ErasuresFailing);
	expect(forgetPerson).not.toHaveBeenCalled();
	await expect(retryErasures(db, now + 3 * DAY)).rejects.toBeInstanceOf(ErasuresFailing);
	expect(forgetPerson).toHaveBeenCalledWith("u-waits");
});

it("a new erasure is asked at once, and its step stays fine while it is young", async () => {
	forgetPerson.mockResolvedValue(undefined);
	await db
		.insert(schema.pendingErasure)
		.values({ userId: "u-new", organizationId: "org-1", createdAt: Date.now(), lastTriedAt: null })
		.run();
	await retryErasures(db);
	expect(forgetPerson).toHaveBeenCalledWith("u-new");
	expect(await db.select().from(schema.pendingErasure).all()).toEqual([]);
});

it("one still failing a day after it began fails the step, so /health/jobs shows it; its row stays", async () => {
	forgetPerson.mockRejectedValue(new Error("unreachable"));
	await db
		.insert(schema.pendingErasure)
		.values({
			userId: "u-stuck",
			organizationId: "org-1",
			createdAt: Date.now() - 2 * DAY,
			lastTriedAt: null,
		})
		.run();
	expect(await runDailyStep(db, "erasures", () => retryErasures(db))).toBe(false);
	expect((await db.select().from(schema.jobRun).all())[0]).toMatchObject({
		name: "erasures",
		ok: false,
	});
	expect(await db.select().from(schema.pendingErasure).all()).toHaveLength(1);
});

it("a run that could not be recorded does not read ok for two days", async () => {
	const now = Date.now();
	// Yesterday's record is all there is, an hour after today's run should have replaced it.
	await db
		.insert(schema.jobRun)
		.values({ name: "prune", lastRunAt: now - DAY - 61 * 60_000, ok: true })
		.run();
	const health = await jobsHealth(db, ["prune"], 1440, now);
	expect(health?.jobs[0]?.state).toBe("late");
});
