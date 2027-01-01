import { runInDurableObject } from "cloudflare:test";
import {
	type InboxItem,
	type MutationInput,
	privateId,
	type Subscription,
} from "@gateweave/track-protocol";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { describe, expect, it } from "vitest";
import migrations from "../drizzle/migrations";
import type { MemberProfile } from "../src";
import * as schema from "../src/db/schema";
import { freshWorkspace, TestClient, type Workspace, whole } from "./client";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const bob: MemberProfile = { ...owner, id: "user-bob", name: "Bob", role: "member" };
const triage: MemberProfile = { ...owner, id: "user-triage", name: "Triage", role: "agent" };
const TEAM_ID = "team-1";
const ISSUE_ID = "issue-1";

/** A workspace with a team and every test member in it. */
async function workspaceWithTeam() {
	const workspace = freshWorkspace();
	for (const member of [owner, alice, bob, triage]) await workspace.syncMember(member);
	let n = 0;
	const as = async (member: MemberProfile, mutation: MutationInput) => {
		const result = await workspace.mutate(member, `client-${member.id}`, `m-${++n}`, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await as(owner, { name: "team.create", args: { id: TEAM_ID, key: "ENG", name: "Engineering" } });
	return { workspace, as };
}

async function inboxOf(workspace: Workspace, member: MemberProfile): Promise<InboxItem[]> {
	return (await workspace.snapshot(member)).inbox;
}

async function itemOf(workspace: Workspace, member: MemberProfile, issueId = ISSUE_ID) {
	return (await inboxOf(workspace, member)).find((item) => item.issueId === issueId);
}

async function subscriptionOf(
	workspace: Workspace,
	member: MemberProfile,
	issueId = ISSUE_ID,
): Promise<Subscription | undefined> {
	return (await workspace.snapshot(member)).subscriptions.find((row) => row.issueId === issueId);
}

const createIssue = (args: { assigneeId?: string | null; createdAt?: number } = {}) =>
	({
		name: "issue.create",
		args: { id: ISSUE_ID, teamId: TEAM_ID, title: "Ship the inbox", sortOrder: "a0", ...args },
	}) satisfies MutationInput;

const comment = (id: string, body = "Looks good") =>
	({ name: "comment.create", args: { id, issueId: ISSUE_ID, body } }) satisfies MutationInput;

async function update(
	workspace: Workspace,
	as: (member: MemberProfile, mutation: MutationInput) => Promise<unknown>,
	member: MemberProfile,
	patch: { status?: "todo" | "in_progress" | "done"; assigneeId?: string | null },
) {
	const issue = whole((await workspace.snapshot(owner)).issues.find((row) => row.id === ISSUE_ID));
	await as(member, {
		name: "issue.update",
		args: { id: ISSUE_ID, baseVersion: issue.version, patch },
	});
}

const inboxUpdate = (
	items: { issueId: string; seen: number }[],
	patch: { read?: boolean; archived?: boolean; snoozedUntil?: number | null },
) => ({ name: "inbox.update", args: { items, patch } }) satisfies MutationInput;

describe("public change feed", () => {
	it("bootstraps an empty workspace at zero and resumes without another reset", async () => {
		const workspace = freshWorkspace();
		expect(await workspace.changes()).toEqual({
			cursor: 0,
			reset: true,
			changes: [],
			hasMore: false,
		});
		expect(await workspace.changes(0)).toEqual({
			cursor: 0,
			reset: false,
			changes: [],
			hasMore: false,
		});
	});

	it("requires a full read instead of returning a partial page after a purge", async () => {
		const { workspace, as } = await workspaceWithTeam();
		const start = await workspace.changes();
		await as(owner, createIssue());
		const visible = await workspace.changes(start.cursor);
		expect(visible.changes).toContainEqual(expect.objectContaining({ key: "ENG-1" }));
		// Simulate a retained revision whose parent row is no longer available.
		const version = visible.cursor + 1;
		await runInDurableObject(workspace, async (_, state) => {
			const db = drizzle(state.storage, { schema });
			db.insert(schema.oplog)
				.values({ version, entity: "issue", entityId: "purged", op: "delete", at: Date.now() })
				.run();
		});
		expect(await workspace.changes(start.cursor)).toEqual({
			cursor: version,
			reset: true,
			changes: [],
			hasMore: false,
		});
		expect(await workspace.changes(version)).toEqual({
			cursor: version,
			reset: false,
			changes: [],
			hasMore: false,
		});
	});

	it("identifies a removed comment without replaying its body", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		await as(owner, comment("gone", "sensitive draft"));
		const start = await workspace.changes();
		await as(owner, { name: "comment.delete", args: { id: "gone" } });
		const page = await workspace.changes(start.cursor);
		expect(page.changes).toContainEqual(
			expect.objectContaining({ kind: "refresh", key: "ENG-1", commentId: "gone" }),
		);
		expect(JSON.stringify(page)).not.toContain("sensitive draft");
	});

	it("advances over private rows and resumes at each visible revision", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		const bootstrap = await workspace.changes();
		expect(bootstrap).toMatchObject({ reset: true, changes: [] });
		const { version } = await as(alice, {
			name: "issue.subscribe",
			args: { issueId: ISSUE_ID, subscribed: true },
		});
		expect(await workspace.changes(bootstrap.cursor)).toEqual({
			cursor: version,
			reset: false,
			hasMore: false,
			changes: [],
		});
		await as(
			bob,
			comment("c1", "[Bob -> Alice] update\n[@Alice](mention:user-alice) confidential detail"),
		);
		const before = await workspace.changes(version);
		const original = before.changes.find((row) => row.kind === "comment");
		expect(original).toMatchObject({
			key: "ENG-1",
			actorId: bob.id,
			commentId: "c1",
			header: "[Bob -> Alice] update",
			bodyHash: expect.stringMatching(/^[0-9a-f]{64}$/),
			mentions: [alice.id],
		});
		expect(JSON.stringify(before)).not.toContain("confidential detail");
		await as(bob, { name: "comment.update", args: { id: "c1", body: "Edited" } });
		await update(workspace, as, owner, { status: "in_progress", assigneeId: alice.id });
		const all = await workspace.changes(before.cursor);
		const changed = all.changes.find((row) => row.kind === "comment");
		expect(changed).toMatchObject({ actorId: bob.id, commentId: "c1", header: null, mentions: [] });
		if (original?.kind !== "comment" || changed?.kind !== "comment")
			throw new Error("Missing comment");
		expect(changed.bodyHash).not.toBe(original.bodyHash);
		expect(all.changes).toContainEqual(
			expect.objectContaining({
				kind: "issue",
				status: "in_progress",
				assigneeId: alice.id,
				actorId: owner.id,
			}),
		);
		const first = await workspace.changes(before.cursor, 1);
		expect(first.hasMore).toBe(true);
		const rest = await workspace.changes(first.cursor);
		expect([...first.changes, ...rest.changes]).toEqual(all.changes);
		expect(await workspace.changes(rest.cursor)).toEqual({
			cursor: all.cursor,
			changes: [],
			reset: false,
			hasMore: false,
		});
	});

	it("refreshes archived children and resets out-of-range cursors", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		await as(owner, comment("a1", "hidden after archive"));
		await update(workspace, as, owner, { status: "done" });
		const before = await workspace.changes();
		await as(owner, { name: "issue.archive", args: { id: ISSUE_ID, archived: true } });
		const page = await workspace.changes(before.cursor);
		expect(page.changes).toContainEqual(expect.objectContaining({ kind: "refresh", key: "ENG-1" }));
		expect(JSON.stringify(page)).not.toContain("hidden after archive");
		expect(await workspace.changes(page.cursor + 1)).toMatchObject({
			reset: true,
			changes: [],
			cursor: page.cursor,
		});
		await runInDurableObject(workspace, async (_, state) => {
			const db = drizzle(state.storage, { schema });
			db.insert(schema.meta)
				.values({ key: "oplog_floor", value: String(before.cursor) })
				.onConflictDoUpdate({ target: schema.meta.key, set: { value: String(before.cursor) } })
				.run();
		});
		expect(await workspace.changes(before.cursor - 1)).toMatchObject({
			reset: true,
			changes: [],
			cursor: page.cursor,
		});
		expect(await workspace.changes(before.cursor)).toEqual(page);
	});
});

describe("private rows", () => {
	it("sends a member's subscription to them alone, and keeps everyone's deltas continuous", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		const watcher = await TestClient.live(workspace, bob);
		const subscriber = await TestClient.live(workspace, alice);

		const { version } = await as(alice, {
			name: "issue.subscribe",
			args: { issueId: ISSUE_ID, subscribed: true },
		});
		const op = await subscriber.op((op) => op.entity === "subscription");
		expect(op).toMatchObject({
			op: "put",
			id: privateId(ISSUE_ID, alice.id),
			data: { issueId: ISSUE_ID, memberId: alice.id, subscribed: true },
		});

		// Bob hears nothing of it; his next delta covers its version without the op.
		await as(owner, comment("comment-1"));
		await watcher.op((op) => op.entity === "comment");
		expect(watcher.ops().some((op) => op.entity === "subscription")).toBe(false);
		expect(watcher.ops().find((op) => op.entity === "comment")?.version).toBeGreaterThan(version);

		expect(await subscriptionOf(workspace, alice)).toMatchObject({ subscribed: true });
		expect(await subscriptionOf(workspace, bob)).toBeUndefined();
	});

	it("leaves other members' private ops out of catch-up", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		const before = (await workspace.snapshot(bob)).version;
		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: true } });
		const head = (await workspace.snapshot(owner)).version;

		const returning = await TestClient.connect(workspace, bob);
		expect(await returning.hello(before)).toEqual({ type: "ready", version: head });
		expect(returning.ops()).toEqual([]);
		expect(returning.through).toBe(head);

		const own = await TestClient.connect(workspace, alice);
		await own.hello(before);
		expect(own.ops().map((op) => op.entity)).toEqual(["subscription"]);
	});
});

describe("subscriptions", () => {
	it("subscribes the creator and the assignee, and tells the assignee", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue({ assigneeId: alice.id }));

		expect(await subscriptionOf(workspace, owner)).toMatchObject({ subscribed: true });
		expect(await subscriptionOf(workspace, alice)).toMatchObject({ subscribed: true });
		expect(await itemOf(workspace, alice)).toMatchObject({
			event: { type: "assigned" },
			actorId: owner.id,
			unread: 1,
			archivedAt: null,
			snoozedUntil: null,
		});
		// Nobody hears of what they did themselves.
		expect(await inboxOf(workspace, owner)).toEqual([]);
	});

	it("subscribes commenters and tells the other subscribers", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		await as(bob, comment("comment-1"));
		expect(await subscriptionOf(workspace, bob)).toMatchObject({ subscribed: true });
		expect(await itemOf(workspace, owner)).toMatchObject({
			event: { type: "comment", commentId: "comment-1" },
			actorId: bob.id,
			unread: 1,
		});

		await as(alice, comment("comment-2"));
		expect(await itemOf(workspace, owner)).toMatchObject({
			event: { type: "comment", commentId: "comment-2" },
			actorId: alice.id,
			unread: 2,
		});
		expect(await itemOf(workspace, bob)).toMatchObject({ actorId: alice.id, unread: 1 });
		expect(await itemOf(workspace, alice)).toBeUndefined();
	});

	it("tells subscribers of status changes, and moves assignments", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue({ assigneeId: alice.id }));
		await as(alice, inboxUpdate([{ issueId: ISSUE_ID, seen: Date.now() }], { read: true }));

		await update(workspace, as, alice, { status: "in_progress" });
		expect(await itemOf(workspace, owner)).toMatchObject({
			event: { type: "status", from: "backlog", to: "in_progress" },
			actorId: alice.id,
		});

		// Bob was not subscribed to hear of the status change, only of being assigned. Alice
		// hears of both, and her item shows the latest.
		await update(workspace, as, owner, { status: "todo", assigneeId: bob.id });
		expect(await itemOf(workspace, bob)).toMatchObject({ event: { type: "assigned" }, unread: 1 });
		expect(await itemOf(workspace, alice)).toMatchObject({
			event: { type: "unassigned" },
			actorId: owner.id,
			unread: 2,
		});
	});

	it("keeps an unsubscribed member out until they are assigned again", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue({ assigneeId: alice.id }));
		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: false } });
		const before = await itemOf(workspace, alice);

		await as(bob, comment("comment-1"));
		await as(alice, comment("comment-2"));
		await as(bob, comment("comment-3"));
		expect(await subscriptionOf(workspace, alice)).toMatchObject({ subscribed: false });
		expect(await itemOf(workspace, alice)).toEqual(before);
		// Unassigning tells only those still subscribed.
		await update(workspace, as, owner, { assigneeId: null });
		expect(await itemOf(workspace, alice)).toEqual(before);

		await update(workspace, as, owner, { assigneeId: alice.id });
		expect(await subscriptionOf(workspace, alice)).toMatchObject({ subscribed: true });
		expect(await itemOf(workspace, alice)).toMatchObject({ event: { type: "assigned" } });
	});

	it("tells subscribers of agents' proposals, and gives agents no inbox", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, {
			name: "agent.update",
			args: { id: triage.id, patch: { proposes: ["status"] } },
		});
		await as(owner, createIssue({ assigneeId: triage.id }));
		expect(await subscriptionOf(workspace, triage)).toBeUndefined();

		const start = await workspace.changes();
		await update(workspace, as, triage, { status: "done" });
		expect((await workspace.changes(start.cursor)).changes).toContainEqual(
			expect.objectContaining({
				kind: "proposal",
				actorId: triage.id,
				status: "open",
				key: "ENG-1",
			}),
		);
		const [proposal] = (await workspace.snapshot(owner)).proposals;
		expect(await itemOf(workspace, owner)).toMatchObject({
			event: {
				type: "proposal",
				proposalId: proposal?.id,
				change: { type: "status", to: "done" },
			},
			actorId: triage.id,
		});
		await as(triage, comment("comment-1"));
		expect((await workspace.snapshot(triage)).subscriptions).toEqual([]);
		expect(await inboxOf(workspace, triage)).toEqual([]);

		const refused = await workspace.mutate(triage, "client-bot", "m-sub", {
			name: "issue.subscribe",
			args: { issueId: ISSUE_ID, subscribed: true },
		});
		expect(refused).toMatchObject({ ok: false, reason: "forbidden" });
	});

	it("tells nobody of imported issues and comments, and leaves the importer out", async () => {
		const { workspace, as } = await workspaceWithTeam();
		const createdAt = Date.UTC(2024, 0, 1);
		await as(owner, createIssue({ assigneeId: alice.id, createdAt }));
		await as(owner, {
			name: "comment.create",
			args: { id: "comment-1", issueId: ISSUE_ID, body: "From before", createdAt },
		});

		expect(await subscriptionOf(workspace, alice)).toMatchObject({ subscribed: true });
		expect(await subscriptionOf(workspace, owner)).toBeUndefined();
		expect(await inboxOf(workspace, alice)).toEqual([]);
	});

	it("refuses to subscribe to a missing issue", async () => {
		const { workspace } = await workspaceWithTeam();
		const result = await workspace.mutate(alice, "client", "m", {
			name: "issue.subscribe",
			args: { issueId: "nope", subscribed: true },
		});
		expect(result).toMatchObject({ ok: false, reason: "not_found" });
	});
});

describe("mentions", () => {
	const mention = (member: MemberProfile) => `[@${member.name}](mention:${member.id})`;

	it("tells and subscribes the people a comment mentions, once each", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		await as(
			bob,
			comment("comment-1", `${mention(alice)} and ${mention(owner)}, ${mention(alice)}?`),
		);

		expect(await subscriptionOf(workspace, alice)).toMatchObject({ subscribed: true });
		expect(await itemOf(workspace, alice)).toMatchObject({
			event: { type: "mention", commentId: "comment-1" },
			actorId: bob.id,
			unread: 1,
		});
		// The owner follows the issue, and hears of the comment as a mention, not twice.
		expect(await itemOf(workspace, owner)).toMatchObject({
			event: { type: "mention", commentId: "comment-1" },
			unread: 1,
		});
		expect(await itemOf(workspace, bob)).toBeUndefined();
	});

	it("tells only the people an edit newly mentions", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		await as(bob, comment("comment-1", `Over to ${mention(alice)}`));
		await as(alice, inboxUpdate([{ issueId: ISSUE_ID, seen: Date.now() }], { read: true }));
		await as(owner, inboxUpdate([{ issueId: ISSUE_ID, seen: Date.now() }], { read: true }));

		await as(bob, {
			name: "comment.update",
			args: { id: "comment-1", body: `Over to ${mention(alice)}, or ${mention(owner)}` },
		});
		expect(await itemOf(workspace, alice)).toMatchObject({ unread: 0 });
		expect(await itemOf(workspace, owner)).toMatchObject({
			event: { type: "mention", commentId: "comment-1" },
			unread: 1,
		});
	});

	it("tells the people a description mentions, except whoever it was just assigned to", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, {
			name: "issue.create",
			args: {
				id: ISSUE_ID,
				teamId: TEAM_ID,
				title: "Ship mentions",
				description: `For ${mention(alice)} and ${mention(bob)}`,
				assigneeId: bob.id,
				sortOrder: "a0",
			},
		});
		expect(await itemOf(workspace, alice)).toMatchObject({
			event: { type: "mention", commentId: null },
			actorId: owner.id,
			unread: 1,
		});
		expect(await itemOf(workspace, bob)).toMatchObject({ event: { type: "assigned" }, unread: 1 });

		// Agents, people who are not members, and the writer are mentioned in text alone.
		const issue = whole(
			(await workspace.snapshot(owner)).issues.find((row) => row.id === ISSUE_ID),
		);
		await as(alice, {
			name: "issue.update",
			args: {
				id: ISSUE_ID,
				baseVersion: issue.version,
				patch: {
					description: `For ${mention(alice)} and ${mention(bob)}, with ${mention(triage)}, [@Nobody](mention:user-nobody) and ${mention(owner)}`,
				},
			},
		});
		expect(await itemOf(workspace, owner)).toMatchObject({
			event: { type: "mention", commentId: null },
			actorId: alice.id,
			unread: 1,
		});
		expect(await itemOf(workspace, bob)).toMatchObject({ event: { type: "assigned" }, unread: 1 });
		expect(await itemOf(workspace, alice)).toMatchObject({ actorId: owner.id, unread: 1 });
		expect((await workspace.snapshot(triage)).subscriptions).toEqual([]);
	});

	it("reaches people who unsubscribed, without subscribing them again", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: false } });
		await as(bob, comment("comment-1", `What do you think, ${mention(alice)}?`));
		expect(await itemOf(workspace, alice)).toMatchObject({ event: { type: "mention" } });
		expect(await subscriptionOf(workspace, alice)).toMatchObject({ subscribed: false });
	});

	it("do nothing for people who turned them off, beyond what they follow", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		await workspace.updateNotificationSettings(alice, { mention: "off" });
		await as(bob, comment("comment-1", `Thanks, ${mention(alice)}`));
		expect(await subscriptionOf(workspace, alice)).toBeUndefined();
		expect(await itemOf(workspace, alice)).toBeUndefined();

		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: true } });
		await as(owner, comment("comment-2", `Agreed, ${mention(alice)}`));
		expect(await itemOf(workspace, alice)).toMatchObject({
			event: { type: "comment", commentId: "comment-2" },
			unread: 1,
		});
	});

	it("ignores mentions in code and in imported comments", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		await as(bob, comment("comment-1", `Write \`${mention(alice)}\` to mention someone`));
		await as(owner, {
			name: "comment.create",
			args: {
				id: "comment-2",
				issueId: ISSUE_ID,
				body: `From before, ${mention(alice)}`,
				createdAt: Date.UTC(2024, 0, 1),
			},
		});
		expect(await itemOf(workspace, alice)).toBeUndefined();
		expect(await subscriptionOf(workspace, alice)).toBeUndefined();
	});
});

describe("inbox.update", () => {
	async function withItem() {
		const setup = await workspaceWithTeam();
		await setup.as(owner, createIssue({ assigneeId: alice.id }));
		const item = await itemOf(setup.workspace, alice);
		if (!item) throw new Error("No inbox item");
		return { ...setup, item };
	}

	it("reads and unreads an item", async () => {
		const { workspace, as, item } = await withItem();
		await as(alice, inboxUpdate([{ issueId: ISSUE_ID, seen: item.updatedAt }], { read: true }));
		expect(await itemOf(workspace, alice)).toMatchObject({ unread: 0 });

		await as(alice, inboxUpdate([{ issueId: ISSUE_ID, seen: 0 }], { read: false }));
		expect(await itemOf(workspace, alice)).toMatchObject({ unread: 1 });
	});

	it("leaves an item unread when it had news the reader had not seen", async () => {
		const { workspace, as, item } = await withItem();
		await as(bob, comment("comment-1"));
		const result = await as(
			alice,
			inboxUpdate([{ issueId: ISSUE_ID, seen: item.updatedAt - 1 }], {
				read: true,
				archived: true,
				snoozedUntil: Date.now() + 60_000,
			}),
		);
		expect(await itemOf(workspace, alice)).toMatchObject({
			unread: 2,
			archivedAt: null,
			snoozedUntil: null,
		});
		// Nothing changed, so nothing was written.
		expect(result.version).toBe((await workspace.snapshot(owner)).version);
	});

	it("archives and snoozes until news brings the item back", async () => {
		const { workspace, as, item } = await withItem();
		const until = Date.now() + 3_600_000;
		await as(alice, inboxUpdate([{ issueId: ISSUE_ID, seen: item.updatedAt }], { archived: true }));
		expect(await itemOf(workspace, alice)).toMatchObject({
			unread: 0,
			archivedAt: expect.any(Number),
		});
		await as(
			alice,
			inboxUpdate([{ issueId: ISSUE_ID, seen: item.updatedAt }], { snoozedUntil: until }),
		);
		expect(await itemOf(workspace, alice)).toMatchObject({ snoozedUntil: until });

		await as(bob, comment("comment-1"));
		expect(await itemOf(workspace, alice)).toMatchObject({
			unread: 1,
			archivedAt: null,
			snoozedUntil: null,
		});

		await as(alice, inboxUpdate([{ issueId: ISSUE_ID, seen: 0 }], { snoozedUntil: until }));
		expect(await itemOf(workspace, alice)).toMatchObject({ snoozedUntil: null });
		await as(
			alice,
			inboxUpdate([{ issueId: ISSUE_ID, seen: Date.now() }], { snoozedUntil: until }),
		);
		await as(alice, inboxUpdate([{ issueId: ISSUE_ID, seen: 0 }], { snoozedUntil: null }));
		expect(await itemOf(workspace, alice)).toMatchObject({ snoozedUntil: null });
	});

	it("skips items that do not exist, and changes only the member's own", async () => {
		const { workspace, as, item } = await withItem();
		await as(
			bob,
			inboxUpdate(
				[
					{ issueId: ISSUE_ID, seen: item.updatedAt },
					{ issueId: "missing", seen: 0 },
				],
				{ read: true },
			),
		);
		expect(await itemOf(workspace, alice)).toMatchObject({ unread: 1 });
	});

	it("refuses agents", async () => {
		const { workspace } = await withItem();
		const result = await workspace.mutate(
			triage,
			"client-bot",
			"m-read",
			inboxUpdate([{ issueId: ISSUE_ID, seen: 0 }], { read: true }),
		);
		expect(result).toMatchObject({ ok: false, reason: "forbidden" });
	});
});

describe("cleanup", () => {
	it("removes a deleted issue's subscriptions and inbox items, telling only their members", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue({ assigneeId: alice.id }));
		const subscriber = await TestClient.live(workspace, alice);
		const watcher = await TestClient.live(workspace, bob);

		await as(owner, { name: "issue.delete", args: { id: ISSUE_ID } });
		await subscriber.op((op) => op.entity === "issue" && op.op === "delete");
		expect(
			subscriber
				.ops()
				.filter(
					(op) => op.op === "delete" && (op.entity === "subscription" || op.entity === "inbox"),
				)
				.map((op) => [op.entity, op.op, op.id]),
		).toEqual([
			["subscription", "delete", privateId(ISSUE_ID, alice.id)],
			["inbox", "delete", privateId(ISSUE_ID, alice.id)],
		]);
		await watcher.op((op) => op.entity === "issue" && op.op === "delete");
		expect(watcher.ops().some((op) => op.entity === "subscription" || op.entity === "inbox")).toBe(
			false,
		);
		expect(await workspace.snapshot(alice)).toMatchObject({ subscriptions: [], inbox: [] });
		expect((await workspace.snapshot(owner)).subscriptions).toEqual([]);
	});

	it("removes a departing member's subscriptions and inbox", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue({ assigneeId: alice.id }));
		await workspace.removeMember(alice.id);
		await workspace.syncMember(alice);
		expect(await workspace.snapshot(alice)).toMatchObject({ subscriptions: [], inbox: [] });
	});

	it("tells nobody twice when a mutation is retried", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue());
		const retried = comment("comment-1");
		await workspace.mutate(bob, "client-bob", "m-retry", retried);
		await workspace.mutate(bob, "client-bob", "m-retry", retried);
		expect(await itemOf(workspace, owner)).toMatchObject({ unread: 1 });
	});
});

describe("workspaces from before the inbox", () => {
	it("subscribes the creators, assignees and commenters of live issues", async () => {
		const { workspace, as } = await workspaceWithTeam();
		await as(owner, createIssue({ assigneeId: alice.id }));
		await as(bob, comment("comment-1"));
		await as(triage, comment("comment-2"));
		await as(owner, {
			name: "issue.create",
			args: { id: "issue-2", teamId: TEAM_ID, title: "Deleted", sortOrder: "a1" },
		});
		await as(owner, { name: "issue.delete", args: { id: "issue-2" } });

		// Undo the inbox's migrations and those after it, then run them again, as when a workspace
		// wakes up after the deploy that brings the inbox.
		const inbox = migrations.journal.entries.find((entry) => entry.tag === "0012_inbox");
		if (!inbox) throw new Error("No inbox migration");
		await runInDurableObject(workspace, async (_, state) => {
			const db = drizzle(state.storage, { schema });
			db.run(sql`drop table statuses`);
			db.run(sql`drop table due_reminders`);
			db.run(sql`drop index issues_due_idx`);
			db.run(sql`drop table notification_settings`);
			db.run(sql`drop table pull_requests`);
			db.run(sql`drop table github_connections`);
			db.run(sql`alter table activities drop column source`);
			db.run(sql`alter table views drop column display`);
			db.run(sql`drop table inbox_items`);
			db.run(sql`drop table subscriptions`);
			db.run(sql`alter table oplog drop column audience`);
			db.run(sql`alter table issues drop column archived_at`);
			db.run(sql`alter table teams drop column archive_after_months`);
			db.run(sql`alter table teams drop column close_after_months`);
			db.run(sql`alter table issues drop column intake`);
			db.run(sql`drop index teams_intake_form_key_unique`);
			db.run(sql`alter table teams drop column intake_form_key`);
			db.run(sql`drop index teams_intake_email_key_unique`);
			db.run(sql`alter table teams drop column intake_email_key`);
			db.run(sql`drop table templates`);
			db.run(sql`drop table requesters`);
			db.run(sql`drop table project_updates`);
			db.run(sql`drop table issue_comment_search`);
			db.run(sql`drop table issue_comment_search_docs`);
			db.run(sql`alter table teams drop column intake_followers`);
			db.run(sql`drop table audit_events`);
			db.run(sql`drop table panel_seats`);
			db.run(sql`drop table panels`);
			db.run(sql`drop table work_run_attempts`);
			db.run(sql`drop table work_run_requests`);
			db.run(sql`drop table signals`);
			db.run(sql`drop table sources`);
			db.run(sql`drop table agent_issue_edits`);
			db.run(sql`drop table rule_logs`);
			db.run(sql`drop table rules`);
			db.run(sql`alter table activities drop column undo`);
			db.run(sql`alter table webhooks drop column secret_start`);
			db.run(sql`drop index teams_intake_form_key_hash_idx`);
			db.run(sql`drop index teams_intake_email_key_hash_idx`);
			db.run(sql`alter table teams drop column intake_form_key_hash`);
			db.run(sql`alter table teams drop column intake_email_key_hash`);
			db.run(sql`drop table feedback_receipts`);
			db.run(sql`drop table feedback_grants`);
			db.run(sql`drop table outbound_excluded_issues`);
			db.run(sql`drop index comments_routed_idx`);
			db.run(sql`alter table comments drop column routing`);
			db.run(sql`alter table comments drop column via`);
			db.run(sql`alter table comments drop column closed_at`);
			db.run(sql`alter table oplog drop column quiet`);
			db.run(sql`alter table comments drop column idempotency_fingerprint`);
			db.run(sql`drop table flows_transitions`);
			db.run(sql`drop table flows_release_links`);
			db.run(sql`drop table issue_approvals`);
			db.run(sql`drop table hold_state`);
			db.run(sql`drop table holds`);
			db.run(sql`alter table teams drop column time_zone`);
			db.run(sql`drop table status_boards`);
			db.run(sql`delete from __drizzle_migrations where created_at >= ${inbox.when}`);
			await migrate(db, migrations);
		});

		for (const member of [owner, alice, bob]) {
			expect((await workspace.snapshot(member)).subscriptions).toEqual([
				expect.objectContaining({ issueId: ISSUE_ID, memberId: member.id, subscribed: true }),
			]);
		}
		expect((await workspace.snapshot(triage)).subscriptions).toEqual([]);
		expect(await inboxOf(workspace, owner)).toEqual([]);
	});
});
