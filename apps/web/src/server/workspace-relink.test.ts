import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { eq, like } from "drizzle-orm";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createDb, type Database, schema } from "./db";

// Real D1, with a stand-in for the workspace objects that keeps the slug each was told.
const { links, fail } = vi.hoisted(() => ({
	links: new Map<string, string>(),
	fail: { next: 0 },
}));
vi.mock("cloudflare:workers", () => ({
	env: {
		WORKSPACE: {
			getByName: (workspace: string) => ({
				relink: async (slug: string) => {
					if (fail.next > 0) {
						fail.next--;
						throw new Error("stand-in: the object did not answer");
					}
					links.set(workspace, slug);
				},
			}),
		},
	},
}));

const { relinkWorkspace, retryRelinks } = await import("./workspace-relink");

let mf: Miniflare;
let db: Database;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "workspace-relink-test" },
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
	links.clear();
	fail.next = 0;
	await db.delete(schema.jobRun).where(like(schema.jobRun.name, "relink:%")).run();
});

async function workspace(id: string, slug: string) {
	await db
		.insert(schema.organization)
		.values({
			id,
			name: slug,
			slug,
			createdAt: new Date(),
		} as typeof schema.organization.$inferInsert)
		.run();
}

it("notes a rename the workspace did not hear of, and the daily run tells it the slug it has now", async () => {
	await workspace("ws-renamed", "acme-new");
	fail.next = 1;
	await expect(relinkWorkspace(db, "ws-renamed", "acme-new")).rejects.toThrow("did not answer");
	expect(links.get("ws-renamed")).toBeUndefined();

	// Renamed again before the run: the run tells the slug D1 has.
	await db
		.update(schema.organization)
		.set({ slug: "acme-newer" })
		.where(eq(schema.organization.id, "ws-renamed"))
		.run();
	await retryRelinks(db);
	expect(links.get("ws-renamed")).toBe("acme-newer");
	// Once told, the note is gone.
	await retryRelinks(db);
	expect(
		await db.select().from(schema.jobRun).where(like(schema.jobRun.name, "relink:%")).all(),
	).toEqual([]);
});

it("keeps a note the run could not finish, and leaves notes older than two days", async () => {
	await workspace("ws-stuck", "stuck");
	fail.next = 1;
	await expect(relinkWorkspace(db, "ws-stuck", "stuck")).rejects.toThrow();
	fail.next = 1;
	await expect(retryRelinks(db)).rejects.toThrow("1 renamed workspaces");
	expect(
		await db.select().from(schema.jobRun).where(like(schema.jobRun.name, "relink:%")).all(),
	).toHaveLength(1);

	// Three days later that note is no longer repeated.
	await retryRelinks(db, Date.now() + 3 * 24 * 60 * 60 * 1000);
	expect(links.get("ws-stuck")).toBeUndefined();
});
