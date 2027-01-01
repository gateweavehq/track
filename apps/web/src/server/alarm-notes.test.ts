import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { noteAlarmStep } from "./alarm-notes";
import { createDb, type Database, schema } from "./db";
import { pruneExpired } from "./db/prune";
import { ALARM_NOTE_MS, DAILY_STEPS, jobsHealth } from "./jobs";

vi.mock("cloudflare:workers", () => ({ env: {} }));

let mf: Miniflare;
let db: Database;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "alarm-notes-test" },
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

const health = (now?: number) => jobsHealth(db, DAILY_STEPS, 1440, now);
const alarm = async (now?: number) =>
	(await health(now))?.jobs.find((job) => job.name === "workspace-alarm");

it("a new install is ok before the daily run has run once", async () => {
	expect((await health())?.ok).toBe(true);
});

it("shows every workspace's failing steps as one entry with no name, until each works again", async () => {
	await noteAlarmStep(db, "ws-secret-1", "digests", true);
	await noteAlarmStep(db, "ws-secret-1", "digests", true);
	await noteAlarmStep(db, "ws-secret-2", "webhooks", true);
	const failing = await health();
	expect(failing?.ok).toBe(false);
	expect(failing?.jobs.filter((job) => job.name === "workspace-alarm")).toEqual([
		{ name: "workspace-alarm", ageMinutes: 0, state: "failed" },
	]);
	expect(JSON.stringify(failing)).not.toContain("ws-secret");

	await noteAlarmStep(db, "ws-secret-1", "digests", false);
	expect((await alarm())?.state).toBe("failed");
	await noteAlarmStep(db, "ws-secret-2", "webhooks", false);
	expect(await alarm()).toEqual({ name: "workspace-alarm", ageMinutes: null, state: "ok" });
});

it("a note nobody writes again stops counting, and the daily run deletes it", async () => {
	await noteAlarmStep(db, "ws-gone", "digests", true);
	expect((await alarm(Date.now() + ALARM_NOTE_MS + 60_000))?.state).toBe("ok");
	await db
		.update(schema.alarmFailure)
		.set({ failedAt: Date.now() - ALARM_NOTE_MS - 60_000 })
		.run();
	await pruneExpired(db);
	expect(await db.select().from(schema.alarmFailure).all()).toEqual([]);
});
