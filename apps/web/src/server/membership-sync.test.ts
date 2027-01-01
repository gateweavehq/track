import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createDb, type Database, schema } from "./db";

// Real D1, with a stand-in for the workspace objects that keeps who is a member, as they do.
const { members, calls, push } = vi.hoisted(() => ({
	members: new Map<string, boolean>(),
	calls: [] as string[],
	push: { before: async (_call: string) => {} },
}));
vi.mock("cloudflare:workers", () => ({
	env: {
		WORKSPACE: {
			getByName: (workspace: string) => {
				const tell = async (what: "sync" | "remove", user: string) => {
					calls.push(`${what} ${workspace} ${user}`);
					await push.before(`${what} ${workspace} ${user}`);
					members.set(`${workspace} ${user}`, what === "sync");
				};
				return {
					syncMember: (profile: { id: string }) => tell("sync", profile.id),
					removeMember: (user: string) => tell("remove", user),
				};
			},
		},
	},
}));

const { pushMembership, retryMemberships } = await import("./membership-sync");
const { asMember } = await import("./workspaces");

let mf: Miniflare;
let db: Database;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "membership-sync-test" },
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
	await db.run("UPDATE deployment SET sign_up = 'open'");
});

afterAll(async () => {
	await mf?.dispose();
});

beforeEach(async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	members.clear();
	calls.length = 0;
	push.before = async () => {};
	await db.delete(schema.jobRun).run();
	await db.delete(schema.organization).run();
	await db.delete(schema.user).run();
	await db
		.insert(schema.organization)
		.values({ id: "org", name: "Acme", slug: "acme", createdAt: new Date(0) })
		.run();
	await person("bob");
});

async function person(id: string) {
	await db
		.insert(schema.user)
		.values({ id, name: id, email: `${id}@people.test` })
		.run();
}

const joins = (userId: string) =>
	db
		.insert(schema.member)
		.values({
			id: crypto.randomUUID(),
			organizationId: "org",
			userId,
			role: "member",
			createdAt: new Date(0),
		})
		.run();

const profile = {
	id: "bob",
	name: "bob",
	email: "bob@people.test",
	image: null,
	role: "member" as const,
};

const leave = (userId: string) =>
	db.delete(schema.member).where(eq(schema.member.userId, userId)).run();
const notes = () => db.select().from(schema.jobRun).all();

it("notes a push that failed, and repeats it until it arrives", async () => {
	await joins("bob");
	await pushMembership(db, "org", "bob");
	await leave("bob");
	push.before = async () => {
		throw new Error("unreachable");
	};
	await expect(pushMembership(db, "org", "bob")).rejects.toThrow("unreachable");
	expect(members.get("org bob")).toBe(true);
	expect(await notes()).toHaveLength(1);

	await expect(retryMemberships(db)).rejects.toThrow("1 memberships did not reach");
	expect(await notes()).toHaveLength(1);

	push.before = async () => {};
	await retryMemberships(db);
	expect(members.get("org bob")).toBe(false);
	expect(await notes()).toEqual([]);
});

it("finds a removal nobody noted", async () => {
	await joins("bob");
	await pushMembership(db, "org", "bob");
	await leave("bob");
	await retryMemberships(db);
	expect(members.get("org bob")).toBe(false);
});

it("leaves someone a member who joins again while the removal is on its way", async () => {
	await joins("bob");
	await pushMembership(db, "org", "bob");
	await leave("bob");
	push.before = async (call) => {
		if (!call.startsWith("remove")) return;
		await joins("bob");
	};
	await retryMemberships(db);
	expect(members.get("org bob")).toBe(true);
});

it("removes someone who leaves while their membership is on its way", async () => {
	await joins("bob");
	push.before = async (call) => {
		if (call.startsWith("sync")) await leave("bob");
	};
	await pushMembership(db, "org", "bob");
	expect(members.get("org bob")).toBe(false);
});

it("makes a write again once the workspace has heard that the person came back", async () => {
	await joins("bob");
	members.set("org bob", false);
	const membership = { workspaceId: "org", jurisdiction: null, workspaceName: "Acme", profile };
	const write = vi.fn(async () =>
		members.get("org bob")
			? { ok: true as const }
			: { ok: false as const, message: "Not a workspace member" },
	);
	expect(await asMember(db, membership, write)).toEqual({ ok: true });
	expect(write).toHaveBeenCalledTimes(2);

	// Someone who did leave stays refused.
	await leave("bob");
	members.set("org bob", false);
	expect(await asMember(db, membership, write)).toMatchObject({ ok: false });
	expect(write).toHaveBeenCalledTimes(3);
});

it("tells a deleted workspace nothing, and drops the note", async () => {
	await db
		.insert(schema.jobRun)
		.values({ name: "membership:gone:bob", lastRunAt: 1, ok: false })
		.run();
	await retryMemberships(db);
	expect(calls).toEqual([]);
	expect(await notes()).toEqual([]);
});

it("asks no more in a run however many people have left", async () => {
	for (let i = 0; i < 40; i++) {
		await db
			.insert(schema.formerMember)
			.values({ userId: `left-${i}`, organizationId: "org" })
			.run();
		await db
			.insert(schema.jobRun)
			.values({ name: `membership:org:noted-${i}`, lastRunAt: i, ok: false })
			.run();
	}
	await retryMemberships(db);
	expect(calls).toHaveLength(15);
	expect(calls.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => `remove org noted-${i}`));
});
