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

const { DAILY_STEPS, handleJobsHealth, jobsHealth, runDailyStep } = await import("./jobs");
const { erasurePause, ErasuresFailing, retryErasures } = await import("./erasure");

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
	});
	expect(health!.jobs.find((job) => job.name === "erasures")?.ageMinutes).toBe(60);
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

it("an erasure that failed waits as long as it has been failing, at least a day and at most a week", () => {
	expect(erasurePause(0, null)).toBe(0);
	expect(erasurePause(0, 60_000)).toBe(DAY);
	expect(erasurePause(0, 3 * DAY)).toBe(3 * DAY);
	expect(erasurePause(0, 30 * DAY)).toBe(7 * DAY);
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
