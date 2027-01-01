import { runInDurableObject } from "cloudflare:test";
import {
	type CommentRouting,
	type InboxItem,
	type MutationInput,
	privateId,
} from "@gateweave/track-protocol";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { describe, expect, it } from "vitest";
import migrations from "../drizzle/migrations";
import type { MemberProfile } from "../src";
import * as schema from "../src/db/schema";
import { freshWorkspace, TestClient, type Workspace } from "./client";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const bob: MemberProfile = { ...owner, id: "user-bob", name: "Bob", role: "member" };
const robot: MemberProfile = { ...owner, id: "user-robot", name: "Robot", role: "agent" };
const ISSUE_ID = "issue-1";

/** A workspace with an issue that the owner created, so follows. */
async function setup() {
	const workspace = freshWorkspace();
	for (const member of [owner, alice, bob, robot]) await workspace.syncMember(member);
	let n = 0;
	const write = async (member: MemberProfile, mutation: MutationInput, via?: "mcp") => {
		const result = await workspace.mutate(
			member,
			`client-${member.id}`,
			`m-${++n}`,
			mutation,
			undefined,
			via,
		);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await write(owner, {
		name: "team.create",
		args: { id: "team-1", key: "ENG", name: "Engineering" },
	});
	await write(owner, {
		name: "issue.create",
		args: { id: ISSUE_ID, teamId: "team-1", title: "Split the talk", sortOrder: "a0" },
	});
	return { workspace, write };
}

const comment = (id: string, body = "Working on it", routing?: Partial<CommentRouting>) =>
	({
		name: "comment.create",
		args: {
			id,
			issueId: ISSUE_ID,
			body,
			...(routing && { routing: { type: "status", ...routing } as CommentRouting }),
		},
	}) as MutationInput;

async function itemOf(workspace: Workspace, member: MemberProfile): Promise<InboxItem | undefined> {
	const id = privateId(ISSUE_ID, member.id);
	return (await workspace.snapshot(member)).inbox.find((item) => item.id === id);
}

async function synced(workspace: Workspace, id: string) {
	return (await workspace.snapshot(owner)).comments.find((row) => row.id === id);
}

describe("comments that came through MCP", () => {
	it("are marked, and make no inbox item without a mention", async () => {
		const { workspace, write } = await setup();
		await write(alice, comment("c-1"), "mcp");
		await write(robot, comment("c-2"), "mcp");
		expect(await synced(workspace, "c-1")).toMatchObject({ via: "mcp" });
		expect(await itemOf(workspace, owner)).toBeUndefined();
	});

	it("still tell the person a mention names", async () => {
		const { workspace, write } = await setup();
		await write(alice, comment("c-1", "[@Bob](mention:user-bob) see this"), "mcp");
		expect(await itemOf(workspace, bob)).toMatchObject({ event: { type: "mention" } });
		expect(await itemOf(workspace, owner)).toBeUndefined();
	});

	it("tell a person a request waits for, and carry its routing state", async () => {
		const { workspace, write } = await setup();
		await write(
			alice,
			comment("c-1", "Which one?", { type: "question", waiting_on: [bob.id] }),
			"mcp",
		);
		expect(await itemOf(workspace, bob)).toMatchObject({
			event: { type: "comment", commentId: "c-1" },
		});
		expect((await synced(workspace, "c-1"))?.routingState).toEqual({
			type: "question",
			waiting_on: [bob.id],
			open: true,
		});
	});

	it("tell only the person waited for, when the kind of request stays in the log", async () => {
		const { workspace, write } = await setup();
		await write(alice, comment("c-1", "A design", { type: "design", waiting_on: [bob.id] }), "mcp");
		expect(await itemOf(workspace, bob)).toMatchObject({ event: { type: "comment" } });
		expect(await itemOf(workspace, owner)).toBeUndefined();
	});

	it("tell followers of a decision", async () => {
		const { workspace, write } = await setup();
		await write(alice, comment("c-1", "Done this way", { type: "decision" }), "mcp");
		expect(await itemOf(workspace, owner)).toMatchObject({ event: { type: "comment" } });
	});

	it("close a request once it is answered, for every replica, and say nothing new to MCP", async () => {
		const { workspace, write } = await setup();
		await write(
			alice,
			comment("c-1", "Which one?", { type: "question", waiting_on: [bob.id] }),
			"mcp",
		);
		const client = await TestClient.live(workspace, owner);
		const before = await workspace.changes();
		await write(bob, comment("c-2", "This one", { type: "ack", ack_of: "c-1" }));
		await client.op(
			(op) =>
				op.op === "put" &&
				op.entity === "comment" &&
				op.id === "c-1" &&
				op.data.routingState?.open === false,
		);
		expect((await synced(workspace, "c-1"))?.routingState?.open).toBe(false);
		const after = await workspace.changes(before.cursor);
		expect(after.changes.map((change) => "commentId" in change && change.commentId)).toEqual([
			"c-2",
		]);
	});

	it("close a request on an archived issue without a word in the public feed", async () => {
		const { workspace, write } = await setup();
		await write(owner, {
			name: "issue.create",
			args: { id: "issue-2", teamId: "team-1", title: "Elsewhere", sortOrder: "a1" },
		});
		await write(
			alice,
			comment("c-1", "Which one?", { type: "question", waiting_on: [bob.id] }),
			"mcp",
		);
		await write(owner, {
			name: "issue.update",
			args: { id: ISSUE_ID, baseVersion: 0, patch: { status: "done" } },
		});
		await write(owner, { name: "issue.archive", args: { id: ISSUE_ID, archived: true } });
		const before = await workspace.changes();
		const answer = comment("c-2", "This one", { type: "ack", ack_of: "c-1" });
		await write(bob, { ...answer, args: { ...answer.args, issueId: "issue-2" } } as MutationInput);
		const after = await workspace.changes(before.cursor);
		expect(after.changes.map((change) => "commentId" in change && change.commentId)).toEqual([
			"c-2",
		]);
		await write(owner, { name: "issue.archive", args: { id: ISSUE_ID, archived: false } });
		expect((await synced(workspace, "c-1"))?.routingState?.open).toBe(false);
	});
});

describe("comments typed in the app", () => {
	it("are marked as such and always make their inbox item", async () => {
		const { workspace, write } = await setup();
		await write(alice, comment("c-0", "I follow"), "mcp");
		const client = await TestClient.live(workspace, alice);
		await client.apply(comment("c-1", "[Alice → Robot] status · on it"));
		expect(await synced(workspace, "c-1")).toMatchObject({ via: "app" });
		expect(await itemOf(workspace, owner)).toMatchObject({
			event: { type: "comment", commentId: "c-1" },
		});
	});
});

describe("comments from before the column", () => {
	it("survive the migration without a mark", async () => {
		const { workspace, write } = await setup();
		await write(alice, comment("c-1", "Old", { type: "question", waiting_on: [bob.id] }));
		const added = migrations.journal.entries.find((entry) => entry.tag.startsWith("0058_"));
		if (!added) throw new Error("No migration");
		await runInDurableObject(workspace, async (_, state) => {
			const db = drizzle(state.storage, { schema });
			db.run(sql`alter table comments drop column via`);
			db.run(sql`alter table comments drop column closed_at`);
			db.run(sql`alter table oplog drop column quiet`);
			db.run(sql`alter table teams drop column time_zone`);
			db.run(sql`drop table status_boards`);
			db.run(sql`delete from __drizzle_migrations where created_at >= ${added.when}`);
			await migrate(db, migrations);
		});
		const old = await synced(workspace, "c-1");
		expect(old).toMatchObject({ body: "Old" });
		expect(old).not.toHaveProperty("via");
		expect(old).not.toHaveProperty("routingState");
	});
});
