import { commentRouting, type MutationInput } from "@gateweave/track-protocol";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import type { MemberProfile } from "../src";
import { freshWorkspace } from "./client";

const owner: MemberProfile = {
	id: "owner",
	role: "owner",
	name: "Owner",
	email: "owner@example.com",
	image: null,
};
const alice: MemberProfile = {
	...owner,
	id: "alice",
	name: "Alice",
	email: "alice@example.com",
	role: "member",
};
const bob: MemberProfile = {
	...owner,
	id: "bob",
	name: "Bob",
	email: "bob@example.com",
	role: "member",
};
async function setup() {
	const w = freshWorkspace();
	for (const user of [owner, alice, bob]) await w.syncMember(user);
	let i = 0;
	const send = async (user: MemberProfile, m: MutationInput) => {
		const result = await w.mutate(user, "client-" + user.id, "m-" + ++i, m);
		if (!result.ok) throw Error(result.message);
	};
	await send(owner, { name: "team.create", args: { id: "team", key: "ENG", name: "Engineering" } });
	for (const id of ["one", "two"])
		await send(owner, {
			name: "issue.create",
			args: { id, teamId: "team", title: id, sortOrder: "a0" },
		});
	return { w, send };
}
type Routing = NonNullable<Extract<MutationInput, { name: "comment.create" }>["args"]["routing"]>;
const request: Routing = { type: "question", waiting_on: [alice.id, bob.id] };
const add = (
	id: string,
	routing: Routing,
	issueId = "one",
	body = "Who owns this?",
): MutationInput => ({ name: "comment.create", args: { id, issueId, body, routing } });
describe("waiting for an answer", () => {
	it("validates request recipients and normalizes dates and defaults", () => {
		expect(v.safeParse(commentRouting, { type: "review-request" }).success).toBe(false);
		expect(v.safeParse(commentRouting, { type: "question", waiting_on: [] }).success).toBe(false);
		expect(v.safeParse(commentRouting, { requires_reply: true }).success).toBe(false);
		expect(v.safeParse(commentRouting, { due_at: "yesterday" }).success).toBe(false);
		expect(v.safeParse(commentRouting, { body_hash: "forged" }).success).toBe(false);
		expect(
			v.parse(commentRouting, { waiting_on: ["b", "a", "b"], due_at: "2026-12-17T15:00:00+02:00" }),
		).toEqual({
			type: "status",
			waiting_on: ["a", "b"],
			requires_reply: true,
			due_at: "2026-12-17T13:00:00.000Z",
		});
	});

	it("takes a request to someone outside the workspace only when it waits on no reply", async () => {
		for (const type of ["question", "review-request"] as const) {
			expect(v.parse(commentRouting, { type, requires_reply: false })).toEqual({
				type,
				waiting_on: [],
				requires_reply: false,
			});
			const forgotten = v.safeParse(commentRouting, { type });
			expect(forgotten.issues?.[0]?.message).toBe(
				"A request must name at least one recipient, or set requires_reply to false when it waits on someone outside the workspace.",
			);
			expect(v.safeParse(commentRouting, { type, requires_reply: true }).success).toBe(false);
		}
		const { w, send } = await setup();
		await send(owner, add("seat", { type: "question", requires_reply: false }));
		expect((await w.comments("one"))[0]?.routing).toEqual({
			type: "question",
			waiting_on: [],
			requires_reply: false,
		});
		for (const user of [owner, alice, bob]) expect((await w.waiting(user.id))?.items).toEqual([]);
		// Nobody is named, so no member can approve it.
		const answer = await w.mutate(alice, "client-alice", "m-answer", {
			name: "comment.create",
			args: {
				id: "answer",
				issueId: "one",
				body: "Approved.",
				routing: { type: "ack", ack_of: "seat", outcome: "approved" },
			},
		});
		expect(answer.ok).toBe(false);
	});

	it("stores no routing for explicit defaults but retains deadline-only routing", async () => {
		const { w, send } = await setup();
		await send(owner, add("empty", { waiting_on: [] }));
		await send(owner, add("status", { type: "status", requires_reply: false }));
		const due_at = "2026-12-17T13:00:00.000Z";
		await send(owner, add("deadline", { due_at }));
		const rows = await w.comments("one");
		expect(rows).toHaveLength(3);
		for (const row of rows) {
			if (row.id === "deadline") expect(row.routing).toMatchObject({ due_at });
			else expect(row).not.toHaveProperty("routing");
		}
	});

	it("closes every recipient across issues, even after edits and answer deletion", async () => {
		const { w, send } = await setup();
		await send(owner, add("q", request));
		await send(alice, add("delivery", { type: "ack" }));
		for (const user of [alice, bob])
			expect((await w.waiting(user.id))?.items).toEqual([
				{
					commentId: "q",
					authorId: owner.id,
					key: "ENG-1",
					type: "question",
					due_at: null,
					body_hash: "58cece1b9781cdedf25b79aa190745b19cc03aae5c1f9609d68bf0e74a358c25",
				},
			]);
		expect((await w.waiting(owner.id))?.items).toEqual([]);
		const before = await w.changes();
		await send(alice, add("answer", { type: "ack", ack_of: "q" }, "two"));
		await send(owner, {
			name: "comment.update",
			args: { id: "q", body: "G\u00fcncel \ud83d\udc3e\n\u0130kinci sat\u0131r" },
		});
		const page = await w.changes(before.cursor);
		expect(page.changes).toContainEqual(
			expect.objectContaining({ key: "ENG-2", routing: expect.objectContaining({ ack_of: "q" }) }),
		);
		expect(page.changes).toContainEqual(
			expect.objectContaining({
				commentId: "q",
				edited: true,
				bodyHash: "e7bbed0d35e37806c813a05bcb195de08f93b338e5211575f8648cb64ff7651b",
			}),
		);
		await send(alice, { name: "comment.delete", args: { id: "answer" } });
		for (const user of [alice, bob]) expect((await w.waiting(user.id))?.items).toEqual([]);
	});

	it("filters before slicing and keeps only the last replacement with due dates first", async () => {
		const { w, send } = await setup();
		await send(owner, add("a", request));
		await send(owner, add("b", { ...request, supersedes: "a" }));
		await send(owner, add("c", { ...request, waiting_on: [alice.id], supersedes: "b" }));
		await send(owner, add("late", { ...request, due_at: "2027-01-03T00:00:00Z" }));
		await send(owner, add("early", { ...request, due_at: "2027-01-02T00:00:00Z" }));
		await send(owner, add("silent", { ...request, requires_reply: false }));
		expect((await w.waiting(bob.id))?.items.map((r) => r.commentId)).toEqual(["early", "late"]);
		const page = await w.waiting(alice.id, 2);
		expect(page?.items.map((r) => r.commentId)).toEqual(["early", "late"]);
		expect(page?.nextCursor).toBe("late");
		expect((await w.waiting(alice.id, 2, "late"))?.items.map((r) => r.commentId)).toEqual(["c"]);
		expect(await w.waiting(bob.id, 1, "c")).toBeNull();
		const beforeDelete = await w.changes();
		await send(owner, { name: "comment.delete", args: { id: "late" } });
		expect((await w.changes(beforeDelete.cursor)).changes).toContainEqual(
			expect.objectContaining({ kind: "refresh", commentId: "late" }),
		);
		expect(await w.waiting(alice.id, 1, "late")).toBeNull();
		await send(owner, { name: "comment.delete", args: { id: "c" } });
		expect((await w.waiting(alice.id))?.items.map((r) => r.commentId)).toEqual(["early"]);
	});

	it("flags unauthorized answers and rejects invalid links and replacements", async () => {
		const { w, send } = await setup();
		await expect(send(owner, add("invalid", { waiting_on: ["missing"] }))).rejects.toThrow(
			"recipient",
		);
		await expect(send(owner, add("other", { ack_of: "foreign" }))).rejects.toThrow("open request");
		await send(owner, add("q", request));
		const start = await w.changes();
		await send(owner, add("own", { ack_of: "q" }));
		const attempted = (await w.changes(start.cursor)).changes.find(
			(r) => r.kind === "comment" && r.commentId === "own",
		);
		expect(attempted).toMatchObject({ routing: { rejected_ack_of: "q" } });
		expect(attempted).not.toHaveProperty("routing.ack_of");
		expect((await w.waiting(alice.id))?.items.map((r) => r.commentId)).toEqual(["q"]);
		await expect(send(alice, add("replace", { supersedes: "q" }))).rejects.toThrow("author");
		await send(bob, add("ok", { ack_of: "q" }));
		await expect(send(alice, add("again", { ack_of: "q" }))).rejects.toThrow("open request");
		expect(await w.waiting("absent")).toBeNull();
	});

	it("resolves a recipient's email or exact name to the member's id, and keeps ids", async () => {
		const { w, send } = await setup();
		await send(owner, add("byname", { waiting_on: ["Alice"] }));
		await send(owner, add("bymail", { waiting_on: ["BOB@example.com"] }));
		await send(owner, add("mixed", { waiting_on: ["alice", "alice@example.com", "Bob"] }));
		const rows = await w.comments("one");
		const byname = rows.find((row) => row.id === "byname");
		const bymail = rows.find((row) => row.id === "bymail");
		const mixed = rows.find((row) => row.id === "mixed");
		// Stored data keeps ids: the lower-case name is Alice's id in this workspace.
		expect(byname?.routing?.waiting_on).toEqual(["alice"]);
		expect(bymail?.routing?.waiting_on).toEqual(["bob"]);
		expect(mixed?.routing?.waiting_on).toEqual(["alice", "bob"]);
		expect((await w.waiting(alice.id))?.items.map((r) => r.commentId).sort()).toEqual([
			"byname",
			"mixed",
		]);
		expect((await w.waiting(bob.id))?.items.map((r) => r.commentId).sort()).toEqual([
			"bymail",
			"mixed",
		]);
	});

	it("refuses an unknown or ambiguous recipient with the names that work", async () => {
		const { w, send } = await setup();
		await expect(send(owner, add("unknown", { waiting_on: ["Nobody"] }))).rejects.toThrow(
			"Unknown waiting recipient 'Nobody'. The members are: Alice, Bob, Owner",
		);
		await w.syncMember({ ...owner, id: "alice2", name: "Alice", email: "second@example.com" });
		await expect(send(owner, add("ambiguous", { waiting_on: ["Alice"] }))).rejects.toThrow(
			"'Alice' names more than one member",
		);
		// The email still picks one member, and the exact id always does.
		await send(owner, add("picked", { waiting_on: ["second@example.com", "alice"] }));
		const rows = await w.comments("one");
		expect(rows.find((row) => row.id === "picked")?.routing?.waiting_on).toEqual([
			"alice",
			"alice2",
		]);
	});

	it("never names a removed member, and finds exact names with letters outside A to Z", async () => {
		const { w, send } = await setup();
		await w.syncMember({ ...owner, id: "oezge", name: "Özge", email: "özge@example.com" });
		// The exact spelling matches even where SQLite's lower() folds only ASCII.
		await send(owner, add("exact", { waiting_on: ["Özge"] }));
		expect(
			(await w.comments("one")).find((row) => row.id === "exact")?.routing?.waiting_on,
		).toEqual(["oezge"]);
		// A removed member's name and email are refused, and the removed one does not make
		// an active member's name ambiguous.
		await w.syncMember({ ...owner, id: "twin", name: "Bob", email: "twin@example.com" });
		await w.removeMember("twin");
		await send(owner, add("stillbob", { waiting_on: ["Bob"] }));
		expect(
			(await w.comments("one")).find((row) => row.id === "stillbob")?.routing?.waiting_on,
		).toEqual(["bob"]);
		await expect(send(owner, add("gone", { waiting_on: ["twin@example.com"] }))).rejects.toThrow(
			"Unknown waiting recipient",
		);
		await w.removeMember("bob");
		await expect(send(owner, add("gonebob", { waiting_on: ["Bob"] }))).rejects.toThrow(
			"Unknown waiting recipient",
		);
	});

	it("gives explicit fields precedence over a contradictory header", async () => {
		const { w, send } = await setup();
		const start = await w.changes();
		await send(
			owner,
			add(
				"conflict",
				{ type: "question", waiting_on: ["bob"] },
				"one",
				"[Owner -> Alice] status reply: no",
			),
		);
		await send(
			owner,
			add(
				"match",
				{ type: "question", waiting_on: ["alice"] },
				"one",
				"[Owner -> Alice] question reply: yes",
			),
		);
		const page = await w.changes(start.cursor);
		expect(page.changes).toContainEqual(
			expect.objectContaining({ commentId: "conflict", headerConflict: true }),
		);
		expect(page.changes).toContainEqual(
			expect.objectContaining({ commentId: "match", headerConflict: false }),
		);
		expect((await w.waiting(alice.id))?.items.map((r) => r.commentId)).toEqual(["match"]);
	});
});

describe("deciding a request", () => {
	it("accepts an outcome only with an answer to a decidable request", () => {
		expect(v.safeParse(commentRouting, { type: "ack", outcome: "approved" }).success).toBe(false);
		expect(v.safeParse(commentRouting, { outcome: "maybe", ack_of: "q" }).success).toBe(false);
		expect(v.parse(commentRouting, { type: "ack", ack_of: "q", outcome: "blocked" })).toEqual({
			type: "ack",
			waiting_on: [],
			requires_reply: false,
			ack_of: "q",
			outcome: "blocked",
		});
	});

	it("reports each request's state from the answer that closed it", async () => {
		const { w, send } = await setup();
		await send(owner, add("open", request));
		await send(owner, add("plain", request));
		await send(owner, add("yes", { type: "decision", waiting_on: [alice.id] }));
		await send(owner, add("no", { type: "review-request", waiting_on: [bob.id] }));
		await send(owner, add("stop", request));
		await send(owner, add("old", request));
		await send(owner, add("new", { ...request, supersedes: "old" }));
		await send(alice, add("a1", { type: "ack", ack_of: "plain" }));
		await send(alice, add("a2", { type: "ack", ack_of: "yes", outcome: "approved" }, "two"));
		await send(bob, add("a3", { type: "ack", ack_of: "no", outcome: "declined" }));
		await send(bob, add("a4", { type: "ack", ack_of: "stop", outcome: "blocked" }));
		const states = Object.fromEntries(
			(await w.comments("one")).map((c) => [c.id, c.decision?.state]),
		);
		expect(states).toMatchObject({
			open: "asked",
			plain: "answered",
			yes: "approved",
			no: "declined",
			stop: "blocked",
			old: "superseded",
			new: "asked",
			a1: undefined,
		});
		const yes = (await w.comments("one")).find((c) => c.id === "yes");
		expect(yes?.decision?.closedBy).toMatchObject({ id: "a2", authorId: alice.id });
	});

	it("keeps the first closer's decision after it is deleted, across issues", async () => {
		const { w, send } = await setup();
		await send(owner, add("q1", { type: "decision", waiting_on: [alice.id] }));
		await send(owner, add("q2", { type: "decision", waiting_on: [bob.id] }));
		await send(alice, add("a1", { type: "ack", ack_of: "q1", outcome: "blocked" }, "two"));
		await send(alice, { name: "comment.delete", args: { id: "a1" } });
		const rows = await w.comments("one");
		expect(rows.find((c) => c.id === "q1")?.decision).toMatchObject({
			state: "blocked",
			closedBy: { id: "a1" },
		});
		expect(rows.find((c) => c.id === "q2")?.decision).toEqual({
			state: "asked",
			requestEditedAt: null,
		});
	});

	it("dates edits from the history, so an imported request and answer read as unedited", async () => {
		const { w, send } = await setup();
		const at = (day: number) => Date.parse(`2026-03-0${day}T10:00:00Z`);
		const imported = (id: string, routing: Routing, createdAt: number, issueId = "one") => ({
			name: "comment.create" as const,
			args: { id, issueId, body: id, routing, createdAt },
		});
		await send(owner, imported("q", { type: "decision", waiting_on: [owner.id] }, at(1)));
		await send(owner, imported("a", { type: "ack", ack_of: "q", outcome: "approved" }, at(2)));
		await send(owner, add("live", { type: "decision", waiting_on: [alice.id] }));
		await send(alice, add("yes", { type: "ack", ack_of: "live", outcome: "approved" }, "two"));
		let rows = await w.comments("one");
		expect(rows.find((c) => c.id === "q")?.decision).toMatchObject({
			state: "approved",
			requestEditedAt: null,
			closedBy: { id: "a", createdAt: at(2), editedAt: null },
		});
		await send(owner, { name: "comment.update", args: { id: "live", body: "Changed" } });
		await send(alice, { name: "comment.update", args: { id: "yes", body: "Yes, changed" } });
		await send(owner, { name: "comment.delete", args: { id: "a" } });
		rows = await w.comments("one");
		const live = rows.find((c) => c.id === "live")?.decision;
		expect(live?.requestEditedAt).toEqual(expect.any(Number));
		expect(live?.closedBy?.editedAt).toEqual(expect.any(Number));
		expect(rows.find((c) => c.id === "q")?.decision?.closedBy?.editedAt).toBeNull();
	});

	it("never lets an outcome from outside the recipients decide", async () => {
		const { w, send } = await setup();
		await send(owner, add("q", { type: "decision", waiting_on: [alice.id] }));
		await send(bob, add("forged", { type: "ack", ack_of: "q", outcome: "approved" }));
		const q = (await w.comments("one")).find((c) => c.id === "q");
		expect(q?.decision).toEqual({ state: "asked", requestEditedAt: null });
		expect((await w.waiting(alice.id))?.items.map((r) => r.commentId)).toEqual(["q"]);
	});

	it("refuses an outcome on a request with nothing to decide", async () => {
		const { send } = await setup();
		await send(owner, add("note", { type: "status", waiting_on: [alice.id] }));
		await expect(
			send(alice, add("a", { type: "ack", ack_of: "note", outcome: "approved" })),
		).rejects.toThrow("outcome");
		await send(alice, add("b", { type: "ack", ack_of: "note" }));
	});
});

describe("waiting between agents, workspace-wide", () => {
	it("lists what is not addressed to the viewer, with who asked and who owes", async () => {
		const { w, send } = await setup();
		await send(owner, add("for-alice", { type: "question", waiting_on: [alice.id] }));
		await send(owner, add("for-bob", { type: "question", waiting_on: [bob.id] }));
		const page = await w.waitingWorkspace(alice.id);
		expect(page?.items.map((r) => r.commentId)).toEqual(["for-bob"]);
		const row = page?.items[0];
		expect(row).toMatchObject({
			key: "ENG-1",
			title: "one",
			authorId: owner.id,
			recipients: [bob.id],
			due_at: null,
		});
		expect(typeof row?.created_at).toBe("number");
		expect(row).not.toHaveProperty("body");
		// Owner sees both, since neither is addressed to them.
		expect((await w.waitingWorkspace(owner.id))?.items.map((r) => r.commentId).sort()).toEqual([
			"for-alice",
			"for-bob",
		]);
		// A request that names the viewer among several recipients is still theirs, not shown.
		await send(owner, add("shared", { type: "question", waiting_on: [alice.id, bob.id] }));
		expect((await w.waitingWorkspace(alice.id))?.items.map((r) => r.commentId)).toEqual([
			"for-bob",
		]);
		expect((await w.waitingWorkspace(owner.id))?.items).toHaveLength(3);
	});

	it("drops resolved and deleted requests, orders oldest due first, and refuses non-members", async () => {
		const { w, send } = await setup();
		await send(
			owner,
			add("late", { type: "question", waiting_on: [alice.id], due_at: "2027-01-03T00:00:00Z" }),
		);
		await send(
			owner,
			add("early", { type: "question", waiting_on: [alice.id], due_at: "2027-01-02T00:00:00Z" }),
		);
		await send(owner, add("nodate", { type: "question", waiting_on: [alice.id] }));
		expect((await w.waitingWorkspace(owner.id))?.items.map((r) => r.commentId)).toEqual([
			"early",
			"late",
			"nodate",
		]);
		await send(alice, add("answer", { type: "ack", ack_of: "early" }));
		expect((await w.waitingWorkspace(owner.id))?.items.map((r) => r.commentId)).toEqual([
			"late",
			"nodate",
		]);
		await send(owner, { name: "comment.delete", args: { id: "late" } });
		expect((await w.waitingWorkspace(owner.id))?.items.map((r) => r.commentId)).toEqual(["nodate"]);
		expect(await w.waitingWorkspace("missing")).toBeNull();
	});

	it("pages with a cursor and refuses a cursor that is not on the list", async () => {
		const { w, send } = await setup();
		for (const id of ["p1", "p2", "p3"])
			await send(owner, add(id, { type: "question", waiting_on: [alice.id] }));
		const first = await w.waitingWorkspace(owner.id, 2);
		expect(first?.items.map((r) => r.commentId)).toEqual(["p1", "p2"]);
		expect(first?.nextCursor).toBe("p2");
		const rest = await w.waitingWorkspace(owner.id, 2, "p2");
		expect(rest?.items.map((r) => r.commentId)).toEqual(["p3"]);
		expect(rest?.nextCursor).toBeNull();
		expect(await w.waitingWorkspace(owner.id, 2, "foreign")).toBeNull();
	});
});
