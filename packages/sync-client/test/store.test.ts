import {
	type Comment,
	type Cycle,
	defaultStatuses,
	type InboxItem,
	type Issue,
	type IssueTemplate,
	type Label,
	type Member,
	type Op,
	type Project,
	type Proposal,
	privateId,
	type Signal,
	type Snapshot,
	type Source,
	type Team,
	type TemplateRepeat,
	toSyncedIssue,
} from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import { openIdbPersistence } from "../src/idb";
import { type PendingMutation, Replica } from "../src/store";

const team: Team = {
	id: "t1",
	key: "ENG",
	name: "Engineering",
	cycles: null,
	archiveAfterMonths: null,
	closeAfterMonths: null,
	intakeForm: false,
	intakeEmail: false,
	intakeFollowers: [],
	createdAt: 1,
	updatedAt: 1,
};
const issue: Issue = {
	id: "i1",
	teamId: "t1",
	number: 1,
	title: "First",
	description: null,
	status: "backlog",
	priority: 0,
	assigneeId: null,
	projectId: null,
	cycleId: null,
	parentId: null,
	startDate: null,
	dueDate: null,
	estimate: null,
	creatorId: "alice",
	labelIds: [],
	sortOrder: "a0",
	version: 2,
	createdAt: 2,
	updatedAt: 2,
	archivedAt: null,
	intake: false,
	outboundExcluded: false,
};
const snapshot: Snapshot = {
	version: 2,
	teams: [team],
	statuses: defaultStatuses("t1", 1),
	issues: [issue],
	labels: [],
	projects: [],
	cycles: [],
	comments: [],
	activities: [],
	proposals: [],
	relations: [],
	projectUpdates: [],
	views: [],
	templates: [],
	members: [],
	subscriptions: [],
	inbox: [],
	pullRequests: [],
	sources: [],
	signals: [],
	rules: [],
	ruleLogs: [],
};

function replica(): Replica {
	const r = new Replica("alice");
	r.reset(snapshot);
	return r;
}

function pending(id: string, mutation: PendingMutation["mutation"]): PendingMutation {
	return { id, mutation, createdAt: 100 };
}

/** Applies ops as a delta covering exactly their versions. */
function applyOps(r: Replica, ops: Op[]): boolean {
	const first = ops[0];
	const last = ops.at(-1);
	if (!first || !last) throw new Error("No ops");
	return r.applyDelta({ from: first.version, to: last.version, ops });
}

/** An issue's op, as the server sends it: an archived issue slim. */
const put = (version: number, data: Issue): Op => ({
	version,
	entity: "issue",
	id: data.id,
	op: "put",
	data: toSyncedIssue(data),
});

const comment = (id: string, issueId: string): Comment => ({
	id,
	issueId,
	body: "Seen it",
	authorId: "alice",
	createdAt: 3,
	updatedAt: 3,
});

describe("Replica", () => {
	it("applies ops in order and skips ones it already has", () => {
		const r = replica();
		expect(applyOps(r, [put(2, issue), put(3, { ...issue, title: "Renamed", version: 3 })])).toBe(
			true,
		);
		expect(r.version).toBe(3);
		expect(r.getState().issues.get("i1")?.title).toBe("Renamed");
	});

	it("refuses ops that leave a gap, without applying any of them", () => {
		const r = replica();
		const before = r.getState();
		expect(applyOps(r, [put(4, { ...issue, title: "Too new" })])).toBe(false);
		expect(r.getState()).toBe(before);
		expect(r.version).toBe(2);
	});

	it("moves to the end of a delta that holds fewer ops than versions", () => {
		const r = replica();
		const renamed = { ...issue, title: "Renamed", version: 4 };
		expect(r.applyDelta({ from: 3, to: 5, ops: [put(4, renamed)] })).toBe(true);
		expect(r.version).toBe(5);
		expect(r.getState().issues.get("i1")?.title).toBe("Renamed");

		// A delta of only other members' ops still moves the version on.
		expect(r.applyDelta({ from: 6, to: 7, ops: [] })).toBe(true);
		expect(r.version).toBe(7);
		// One it already has is skipped; one that starts later leaves a gap.
		expect(r.applyDelta({ from: 3, to: 5, ops: [put(4, issue)] })).toBe(true);
		expect(r.getState().issues.get("i1")?.title).toBe("Renamed");
		expect(r.applyDelta({ from: 9, to: 9, ops: [] })).toBe(false);
		expect(r.version).toBe(7);
	});

	it("keeps untouched tables and rows identical across changes", () => {
		const r = replica();
		const before = r.getState();
		applyOps(r, [{ version: 3, entity: "issue", id: "i1", op: "delete" }]);
		const after = r.getState();
		expect(after.teams).toBe(before.teams);
		expect(after.members).toBe(before.members);
		expect(after.issues).not.toBe(before.issues);
		expect(after.issues.has("i1")).toBe(false);
	});

	it("keeps archived issues out of the active ones, which an archived issue's change leaves alone", () => {
		const r = replica();
		const old = { ...issue, id: "i2", number: 2, status: "done", archivedAt: 5, version: 3 };
		applyOps(r, [put(3, old)]);
		const before = r.getState();
		expect([...before.issues.keys()]).toEqual(["i1", "i2"]);
		expect([...before.activeIssues.keys()]).toEqual(["i1"]);

		// An edit to the archived issue changes every issue's map, and not the active ones'.
		applyOps(r, [put(4, { ...old, title: "Renamed", version: 4 })]);
		expect(r.getState().issues).not.toBe(before.issues);
		expect(r.getState().activeIssues).toBe(before.activeIssues);

		// Archiving, restoring and editing an active issue each change them, pending or confirmed.
		r.addPending(
			pending("m1", {
				name: "issue.update",
				args: { id: "i1", baseVersion: 2, patch: { status: "done" } },
			}),
			pending("m2", { name: "issue.archive", args: { id: "i1", archived: true } }),
		);
		expect(r.getState().activeIssues.size).toBe(0);
		applyOps(r, [put(5, { ...old, title: "Renamed", archivedAt: null, version: 5 })]);
		expect([...r.getState().activeIssues.keys()]).toEqual(["i2"]);
		r.removePending("m2");
		r.removePending("m1");
		expect([...r.getState().activeIssues.keys()].sort()).toEqual(["i1", "i2"]);
		expect(r.getState().activeIssues.get("i1")?.status).toBe("backlog");
	});

	it("shows pending mutations on top of the confirmed state", () => {
		const r = replica();
		const teams = r.getState().teams;
		r.addPending(
			pending("m1", {
				name: "issue.update",
				args: { id: "i1", baseVersion: 2, patch: { status: "todo" } },
			}),
		);
		expect(r.getState().issues.get("i1")?.status).toBe("todo");
		expect(r.getState().teams).toBe(teams);
		// Storage only ever sees confirmed state.
		expect(r.snapshot().issues[0]?.status).toBe("backlog");
	});

	it("predicts the original dates of an import, and no later than the mutation", () => {
		const r = replica();
		const now = Date.UTC(2026, 9, 30);
		const opened = Date.UTC(2024, 2, 1);
		r.addPending({
			id: "m1",
			createdAt: now,
			mutation: {
				name: "issue.create",
				args: { ...issue, id: "i2", labelIds: [], createdAt: opened },
			},
		});
		r.addPending({
			id: "m2",
			createdAt: now,
			mutation: {
				name: "comment.create",
				args: { id: "c1", issueId: "i2", body: "Old", createdAt: opened },
			},
		});
		r.addPending({
			id: "m3",
			createdAt: now,
			mutation: { name: "issue.create", args: { ...issue, id: "i3", createdAt: now + 1000 } },
		});
		expect(r.getState().issues.get("i2")).toMatchObject({ createdAt: opened, updatedAt: now });
		expect(r.getState().comments.get("c1")).toMatchObject({ createdAt: opened });
		expect(r.getState().activeIssues.get("i3")?.createdAt).toBe(now);
	});

	it("predicts dates and estimates, and clearing them", () => {
		const r = replica();
		r.addPending(
			pending("m1", {
				name: "issue.update",
				args: { id: "i1", baseVersion: 2, patch: { dueDate: "2026-11-20", estimate: 3 } },
			}),
		);
		expect(r.getState().issues.get("i1")).toMatchObject({ dueDate: "2026-11-20", estimate: 3 });
		r.addPending(
			pending("m2", {
				name: "issue.update",
				args: { id: "i1", baseVersion: 2, patch: { dueDate: null } },
			}),
		);
		expect(r.getState().issues.get("i1")).toMatchObject({ dueDate: null, estimate: 3 });
	});

	it("predicts a new parent, and taking it away", () => {
		const r = replica();
		r.addPending(
			pending("m1", {
				name: "issue.update",
				args: { id: "i1", baseVersion: 2, patch: { parentId: "i0" } },
			}),
		);
		expect(r.getState().issues.get("i1")?.parentId).toBe("i0");
		r.removePending("m1");
		expect(r.getState().issues.get("i1")?.parentId).toBeNull();
	});

	it("predicts relations, one per pair, and replacing the pair's", () => {
		const r = new Replica("alice");
		const other: Issue = { ...issue, id: "i2", number: 2 };
		r.reset({ ...snapshot, issues: [issue, other] });
		const relate = (id: string, type: "blocks" | "related", from: string, to: string) =>
			pending(id, {
				name: "relation.create",
				args: { id, type, issueId: from, relatedIssueId: to },
			});

		r.addPending(relate("m1", "blocks", "i1", "i2"));
		expect([...r.getState().relations.values()]).toEqual([
			{
				id: "m1",
				type: "blocks",
				issueId: "i1",
				relatedIssueId: "i2",
				creatorId: "alice",
				createdAt: 100,
			},
		]);
		r.addPending(relate("m2", "blocks", "i1", "i2"));
		r.addPending(relate("m3", "related", "i2", "i1"));
		expect([...r.getState().relations.keys()]).toEqual(["m3"]);
		r.addPending(relate("m4", "related", "i1", "i1"));
		r.addPending(relate("m5", "related", "i1", "i9"));
		expect([...r.getState().relations.keys()]).toEqual(["m3"]);

		r.addPending(pending("m6", { name: "relation.delete", args: { id: "m3" } }));
		expect(r.getState().relations.size).toBe(0);
	});

	it("predicts project updates, only the author's edits, and replays them over the server's", () => {
		const launch: Project = {
			id: "p1",
			name: "Launch",
			description: null,
			status: "started",
			leadId: null,
			targetDate: null,
			createdAt: 1,
			updatedAt: 1,
		};
		const byBob = {
			id: "u0",
			projectId: "p1",
			authorId: "bob",
			health: "on_track" as const,
			body: "Fine",
			createdAt: 1,
			updatedAt: 1,
		};
		const r = new Replica("alice");
		r.reset({ ...snapshot, projects: [launch], projectUpdates: [byBob] });
		const post = pending("m1", {
			name: "projectUpdate.create",
			args: { id: "u1", projectId: "p1", health: "at_risk", body: "Blocked on review" },
		});
		r.addPending(
			post,
			pending("m2", {
				name: "projectUpdate.update",
				args: { id: "u1", patch: { health: "off_track" } },
			}),
			// Bob's update is not Alice's to edit, and she is not an admin to delete it.
			pending("m3", { name: "projectUpdate.update", args: { id: "u0", patch: { body: "Mine" } } }),
			pending("m4", { name: "projectUpdate.delete", args: { id: "u0" } }),
			// No such project.
			pending("m5", {
				name: "projectUpdate.create",
				args: { id: "u2", projectId: "p9", health: "on_track", body: "Hello" },
			}),
		);
		expect([...r.getState().projectUpdates.values()]).toEqual([
			byBob,
			{
				id: "u1",
				projectId: "p1",
				authorId: "alice",
				health: "off_track",
				body: "Blocked on review",
				createdAt: 100,
				updatedAt: 100,
			},
		]);

		// The server's row arrives before the ack: the create is skipped, the edit replayed.
		const confirmed = {
			...byBob,
			id: "u1",
			authorId: "alice",
			health: "at_risk" as const,
			body: "Blocked on review",
			createdAt: 3,
			updatedAt: 3,
		};
		expect(
			applyOps(r, [{ version: 3, entity: "projectUpdate", id: "u1", op: "put", data: confirmed }]),
		).toBe(true);
		expect(r.getState().projectUpdates.get("u1")).toMatchObject({
			health: "off_track",
			createdAt: 3,
		});

		// An admin deletes a project, and its updates go with it.
		const admin = new Replica("olivia");
		admin.reset({
			...snapshot,
			projects: [launch],
			projectUpdates: [byBob],
			members: [
				{
					id: "olivia",
					name: "Olivia",
					email: "olivia@example.com",
					image: null,
					role: "owner",
					proposes: [],
					removedAt: null,
				},
			],
		});
		admin.addPending(pending("m6", { name: "project.delete", args: { id: "p1" } }));
		expect(admin.getState().projectUpdates.size).toBe(0);
	});

	it("predicts rules, and replays them over the server's result", () => {
		const r = replica();
		r.addPending(
			pending("m1", {
				name: "rule.create",
				args: {
					id: "r1",
					name: "Assign bugs",
					enabled: true,
					trigger: { kind: "issue.created" },
					conditions: [],
					actions: [{ kind: "assign", memberId: "alice" }],
				},
			}),
		);
		expect(r.getState().rules.get("r1")).toEqual({
			id: "r1",
			name: "Assign bugs",
			enabled: true,
			trigger: { kind: "issue.created" },
			conditions: [],
			actions: [{ kind: "assign", memberId: "alice" }],
			creatorId: "alice",
			createdAt: 100,
			updatedAt: 100,
		});
		const saved = { ...r.getState().rules.get("r1"), createdAt: 3, updatedAt: 3 } as never;
		applyOps(r, [{ version: 3, entity: "rule", id: "r1", op: "put", data: saved }]);
		expect(r.getState().rules.get("r1")?.createdAt).toBe(3);

		r.addPending(
			pending("m2", { name: "rule.update", args: { id: "r1", patch: { enabled: false } } }),
		);
		expect(r.getState().rules.get("r1")?.enabled).toBe(false);
		r.addPending(pending("m3", { name: "rule.delete", args: { id: "r1" } }));
		expect(r.getState().rules.has("r1")).toBe(false);
	});

	it("predicts saved views, and replays them over the server's result", () => {
		const r = replica();
		const filters = { statuses: ["todo" as const] };
		r.addPending(
			pending("m1", {
				name: "view.create",
				args: { id: "v1", name: "Todo", personal: false, layout: "list", filters },
			}),
			pending("m2", {
				name: "view.create",
				args: { id: "v2", name: "Mine", personal: true, layout: "board", filters: {} },
			}),
		);
		expect(r.getState().views.get("v1")).toEqual({
			id: "v1",
			name: "Todo",
			ownerId: null,
			layout: "list",
			filters,
			display: null,
			creatorId: "alice",
			createdAt: 100,
			updatedAt: 100,
		});
		expect(r.getState().views.get("v2")?.ownerId).toBe("alice");

		// The server has applied the first; replaying it keeps the server's row.
		const saved = {
			id: "v1",
			name: "Todo",
			ownerId: null,
			layout: "list" as const,
			filters,
			display: null,
			creatorId: "alice",
			createdAt: 3,
			updatedAt: 3,
		};
		applyOps(r, [{ version: 3, entity: "view", id: "v1", op: "put", data: saved }]);
		expect(r.getState().views.get("v1")?.createdAt).toBe(3);

		r.addPending(
			pending("m3", {
				name: "view.update",
				args: { id: "v1", patch: { name: "Open", personal: true, layout: "table" } },
			}),
		);
		expect(r.getState().views.get("v1")).toMatchObject({
			name: "Open",
			ownerId: "alice",
			layout: "table",
			filters,
		});
		r.addPending(pending("m4", { name: "view.delete", args: { id: "v2" } }));
		expect(r.getState().views.has("v2")).toBe(false);
	});

	it("predicts a view's display options, kept in their stored form", () => {
		const r = replica();
		r.addPending(
			pending("m1", {
				name: "view.create",
				args: {
					id: "v1",
					name: "By priority",
					personal: false,
					layout: "board",
					filters: {},
					display: { groupBy: "priority", orderBy: "manual", columns: ["title", "id", "status"] },
				},
			}),
			pending("m2", {
				name: "view.create",
				args: {
					id: "v2",
					name: "Plain",
					personal: false,
					layout: "list",
					filters: {},
					display: { groupBy: "status" },
				},
			}),
		);
		// Defaults are dropped and lists put in order, as the server stores them.
		expect(r.getState().views.get("v1")?.display).toEqual({
			groupBy: "priority",
			columns: ["id", "title", "status"],
		});
		expect(r.getState().views.get("v2")?.display).toBeNull();

		r.addPending(
			pending("m3", {
				name: "view.update",
				args: { id: "v1", patch: { display: { orderBy: "dueDate" } } },
			}),
			pending("m4", { name: "view.update", args: { id: "v2", patch: { name: "Still plain" } } }),
		);
		expect(r.getState().views.get("v1")?.display).toEqual({ orderBy: "dueDate" });
		expect(r.getState().views.get("v2")?.display).toBeNull();

		r.addPending(
			pending("m5", { name: "view.update", args: { id: "v1", patch: { display: null } } }),
		);
		expect(r.getState().views.get("v1")?.display).toBeNull();
	});

	it("leaves views the user may not change to the server", () => {
		const r = replica();
		const view = (id: string, ownerId: string | null) => ({
			id,
			name: id,
			ownerId,
			layout: "list" as const,
			filters: {},
			display: null,
			creatorId: "bob",
			createdAt: 3,
			updatedAt: 3,
		});
		const alice = {
			id: "alice",
			name: "Alice",
			email: "alice@example.com",
			image: null,
			role: "member" as const,
			proposes: [],
			removedAt: null,
		};
		applyOps(r, [
			{ version: 3, entity: "view", id: "shared", op: "put", data: view("shared", null) },
			{ version: 4, entity: "view", id: "bobs", op: "put", data: view("bobs", "bob") },
			{ version: 5, entity: "member", id: "alice", op: "put", data: alice },
		]);

		r.addPending(
			pending("m1", { name: "view.update", args: { id: "shared", patch: { name: "Mine" } } }),
			pending("m2", { name: "view.delete", args: { id: "bobs" } }),
		);
		expect(r.getState().views.get("shared")?.name).toBe("shared");
		expect(r.getState().views.has("bobs")).toBe(true);

		// An admin changes shared views, but still not someone's personal one.
		applyOps(r, [
			{ version: 6, entity: "member", id: "alice", op: "put", data: { ...alice, role: "admin" } },
		]);
		expect(r.getState().views.get("shared")?.name).toBe("Mine");
		expect(r.getState().views.has("bobs")).toBe(true);
	});

	it("predicts deleting an issue takes its relations and frees its sub-issues", () => {
		const r = new Replica("alice");
		const child: Issue = { ...issue, id: "i2", number: 2, parentId: "i1" };
		const other: Issue = { ...issue, id: "i3", number: 3 };
		r.reset({
			...snapshot,
			issues: [issue, child, other],
			relations: [
				{
					id: "r1",
					type: "blocks",
					issueId: "i3",
					relatedIssueId: "i1",
					creatorId: "alice",
					createdAt: 1,
				},
				{
					id: "r2",
					type: "related",
					issueId: "i2",
					relatedIssueId: "i3",
					creatorId: "alice",
					createdAt: 1,
				},
			],
		});

		r.addPending(pending("m1", { name: "issue.delete", args: { id: "i1" } }));

		expect([...r.getState().relations.keys()]).toEqual(["r2"]);
		expect(r.getState().issues.get("i2")?.parentId).toBeNull();
	});

	it("rebases pending mutations over newer server state", () => {
		const r = replica();
		r.addPending(
			pending("m1", {
				name: "issue.update",
				args: { id: "i1", baseVersion: 2, patch: { status: "todo" } },
			}),
		);
		// Someone else renamed the issue meanwhile.
		applyOps(r, [put(3, { ...issue, title: "Renamed", version: 3 })]);
		const shown = r.getState().issues.get("i1");
		expect(shown?.title).toBe("Renamed");
		expect(shown?.status).toBe("todo");
	});

	it("drops a mutation's effect when it is removed", () => {
		const r = replica();
		r.addPending(pending("m1", { name: "issue.delete", args: { id: "i1" } }));
		expect(r.getState().issues.has("i1")).toBe(false);
		r.removePending("m1");
		expect(r.getState().issues.get("i1")).toEqual(issue);
	});

	it("predicts issue numbers and keeps the server's once it arrives", () => {
		const r = replica();
		const create = pending("m1", {
			name: "issue.create",
			args: {
				id: "i2",
				teamId: "t1",
				title: "Second",
				description: null,
				status: "backlog",
				priority: 0,
				assigneeId: null,
				projectId: null,
				cycleId: null,
				parentId: null,
				startDate: null,
				dueDate: null,
				estimate: null,
				labelIds: [],
				sortOrder: "a1",
			},
		});
		r.addPending(create);
		expect(r.getState().issues.get("i2")).toMatchObject({ number: 2, creatorId: "alice" });

		// The server numbered it 5; until the ack arrives the mutation is still pending, and
		// replaying it must not overwrite the server's row.
		const created: Issue = { ...issue, id: "i2", title: "Second", number: 5, version: 3 };
		applyOps(r, [put(3, created)]);
		expect(r.getState().issues.get("i2")).toEqual(created);
		r.removePending("m1");
		expect(r.getState().issues.get("i2")).toEqual(created);
	});

	it("ignores mutations it cannot predict and leaves them to the server", () => {
		const r = replica();
		r.addPending(
			pending("m1", {
				name: "issue.update",
				args: { id: "missing", baseVersion: 0, patch: { title: "Nope" } },
			}),
		);
		expect(r.getState().issues.size).toBe(1);
		expect(r.pending).toHaveLength(1);
	});

	it("predicts label changes, and replays them safely over the server's result", () => {
		const r = replica();
		r.addPending(
			pending("m1", { name: "label.create", args: { id: "l1", name: "Bug", color: "#e5484d" } }),
			pending("m2", { name: "issue.addLabel", args: { id: "i1", labelId: "l1" } }),
			pending("m3", { name: "issue.addLabel", args: { id: "i1", labelId: "l1" } }),
		);
		expect(r.getState().labels.get("l1")).toMatchObject({ name: "Bug" });
		expect(r.getState().activeIssues.get("i1")?.labelIds).toEqual(["l1"]);

		// The server has applied all three; the acks have not arrived yet.
		const label = { id: "l1", name: "Bug", color: "#e5484d", createdAt: 3, updatedAt: 3 };
		applyOps(r, [
			{ version: 3, entity: "label", id: "l1", op: "put", data: label },
			put(4, { ...issue, labelIds: ["l1"], version: 4 }),
		]);
		expect(r.getState().activeIssues.get("i1")?.labelIds).toEqual(["l1"]);

		r.addPending(pending("m4", { name: "issue.removeLabel", args: { id: "i1", labelId: "l1" } }));
		expect(r.getState().activeIssues.get("i1")?.labelIds).toEqual([]);
	});

	it("predicts a label's deletion on every issue that has it", () => {
		const r = replica();
		const label = { id: "l1", name: "Bug", color: "#e5484d", createdAt: 3, updatedAt: 3 };
		applyOps(r, [
			{ version: 3, entity: "label", id: "l1", op: "put", data: label },
			put(4, { ...issue, labelIds: ["l1"], version: 4 }),
		]);

		r.addPending(pending("m1", { name: "label.delete", args: { id: "l1" } }));

		expect(r.getState().labels.has("l1")).toBe(false);
		expect(r.getState().activeIssues.get("i1")?.labelIds).toEqual([]);
	});

	it("leaves issues with unknown labels to the server", () => {
		const r = replica();
		r.addPending(
			pending("m1", {
				name: "issue.create",
				args: {
					id: "i2",
					teamId: "t1",
					title: "Labeled",
					description: null,
					status: "backlog",
					priority: 0,
					assigneeId: null,
					projectId: null,
					cycleId: null,
					parentId: null,
					startDate: null,
					dueDate: null,
					estimate: null,
					labelIds: ["unknown"],
					sortOrder: "a1",
				},
			}),
			pending("m2", { name: "issue.addLabel", args: { id: "i1", labelId: "unknown" } }),
		);
		expect(r.getState().issues.has("i2")).toBe(false);
		expect(r.getState().activeIssues.get("i1")?.labelIds).toEqual([]);
	});

	it("predicts ordinary comments with explicit routing defaults", () => {
		const r = replica();
		r.addPending(
			pending("plain", {
				name: "comment.create",
				args: {
					id: "plain",
					issueId: "i1",
					body: "Hi",
					routing: { type: "status", waiting_on: [], requires_reply: false },
				},
			}),
		);
		expect(r.getState().comments.get("plain")?.body).toBe("Hi");
	});

	it("waits for the server to validate typed requests", () => {
		const r = replica();
		r.addPending(
			pending("typed", {
				name: "comment.create",
				args: {
					id: "typed",
					issueId: "i1",
					body: "Question",
					routing: { type: "question", waiting_on: ["alice"], requires_reply: true },
				},
			}),
		);
		expect(r.getState().comments.has("typed")).toBe(false);
	});

	it("predicts comments, and replays them safely over the server's result", () => {
		const r = replica();
		r.addPending(
			pending("m1", { name: "comment.create", args: { id: "c1", issueId: "i1", body: "Hi" } }),
			pending("m2", { name: "comment.create", args: { id: "c2", issueId: "gone", body: "Hm" } }),
		);
		expect(r.getState().comments.get("c1")).toMatchObject({ authorId: "alice", body: "Hi" });
		expect(r.getState().comments.has("c2")).toBe(false);

		const comment = { id: "c1", issueId: "i1", authorId: "alice", body: "Hi", createdAt: 3 };
		applyOps(r, [
			{ version: 3, entity: "comment", id: "c1", op: "put", data: { ...comment, updatedAt: 3 } },
		]);
		r.addPending(pending("m3", { name: "comment.update", args: { id: "c1", body: "Hi there" } }));
		expect(r.getState().comments.get("c1")).toMatchObject({ body: "Hi there", createdAt: 3 });

		r.removePending("m1");
		r.removePending("m2");
		r.addPending(pending("m4", { name: "comment.delete", args: { id: "c1" } }));
		expect(r.getState().comments.has("c1")).toBe(false);
	});

	it("leaves other people's comments to the server unless the user is an admin", () => {
		const r = replica();
		const comment = {
			id: "c1",
			issueId: "i1",
			authorId: "bob",
			body: "Mine",
			createdAt: 3,
			updatedAt: 3,
		};
		const alice = {
			id: "alice",
			name: "Alice",
			email: "alice@example.com",
			image: null,
			role: "member" as const,
			proposes: [],
			removedAt: null,
		};
		applyOps(r, [
			{ version: 3, entity: "comment", id: "c1", op: "put", data: comment },
			{ version: 4, entity: "member", id: "alice", op: "put", data: alice },
		]);

		r.addPending(
			pending("m1", { name: "comment.update", args: { id: "c1", body: "Not yours" } }),
			pending("m2", { name: "comment.delete", args: { id: "c1" } }),
		);
		expect(r.getState().comments.get("c1")?.body).toBe("Mine");

		applyOps(r, [
			{ version: 5, entity: "member", id: "alice", op: "put", data: { ...alice, role: "admin" } },
		]);
		expect(r.getState().comments.has("c1")).toBe(false);
	});

	it("predicts that an issue's comments and history go with it", () => {
		const r = replica();
		applyOps(r, [
			{
				version: 3,
				entity: "comment",
				id: "c1",
				op: "put",
				data: {
					id: "c1",
					issueId: "i1",
					authorId: "alice",
					body: "Hi",
					createdAt: 3,
					updatedAt: 3,
				},
			},
			{
				version: 4,
				entity: "activity",
				id: "a1",
				op: "put",
				data: {
					id: "a1",
					issueId: "i1",
					actorId: "alice",
					change: { type: "status", from: "backlog", to: "todo" },
					proposedBy: null,
					source: null,
					createdAt: 4,
					updatedAt: 4,
				},
			},
			{
				version: 5,
				entity: "proposal",
				id: "p1",
				op: "put",
				data: {
					id: "p1",
					issueId: "i1",
					agentId: "bot",
					change: { type: "status", to: "done" },
					createdAt: 5,
					updatedAt: 5,
				},
			},
		]);

		r.addPending(pending("m1", { name: "issue.delete", args: { id: "i1" } }));

		expect(r.getState().comments.size).toBe(0);
		expect(r.getState().activities.size).toBe(0);
		expect(r.getState().proposals.size).toBe(0);
	});

	it("predicts what an admin sets an agent to propose", () => {
		const r = replica();
		const member = (id: string, role: Member["role"]): Member => ({
			id,
			name: id,
			email: `${id}@example.com`,
			image: null,
			role,
			proposes: [],
			removedAt: null,
		});
		applyOps(r, [
			{ version: 3, entity: "member", id: "alice", op: "put", data: member("alice", "member") },
			{ version: 4, entity: "member", id: "bot", op: "put", data: member("bot", "agent") },
		]);
		const setting = pending("m1", {
			name: "agent.update",
			args: { id: "bot", patch: { proposes: ["labels", "status", "labels"] } },
		});

		// Only admins set it, so a member's attempt is left to the server to refuse.
		r.addPending(setting);
		expect(r.getState().members.get("bot")?.proposes).toEqual([]);

		applyOps(r, [
			{ version: 5, entity: "member", id: "alice", op: "put", data: member("alice", "admin") },
		]);
		expect(r.getState().members.get("bot")?.proposes).toEqual(["status", "labels"]);
	});

	describe("archive", () => {
		const archive = (id: string, archived: boolean) =>
			pending(id, { name: "issue.archive", args: { id: "i1", archived } });

		it("predicts archiving a closed issue, and leaves an open one alone", () => {
			const r = replica();
			r.addPending(archive("m1", true));
			expect(r.getState().issues.get("i1")?.archivedAt).toBeNull();

			applyOps(r, [put(3, { ...issue, status: "done", version: 3 })]);
			expect(r.getState().issues.get("i1")?.archivedAt).toBe(100);
		});

		it("predicts the archived issue as the server sends it: slim, without what belongs to it", () => {
			const r = replica();
			const other = { ...issue, id: "i2", number: 2, version: 3 };
			const linked = (id: string, issueIds: string[]): Op => ({
				version: id === "pr1" ? 7 : 8,
				entity: "pullRequest",
				id,
				op: "put",
				data: {
					id,
					repository: "acme/app",
					number: id === "pr1" ? 1 : 2,
					title: "Fix",
					url: `https://github.com/acme/app/pull/${id}`,
					state: "open",
					branch: "eng-1",
					revision: "0".repeat(40),
					author: null,
					issueIds,
					closingIssueIds: [],
					createdAt: 3,
					updatedAt: 3,
				},
			});
			applyOps(r, [
				put(3, { ...issue, description: "Details", status: "done", version: 3 }),
				put(4, other),
				{ version: 5, entity: "comment", id: "c1", op: "put", data: comment("c1", "i1") },
				{ version: 6, entity: "comment", id: "c2", op: "put", data: comment("c2", "i2") },
				linked("pr1", ["i1"]),
				linked("pr2", ["i1", "i2"]),
			]);
			r.addPending(archive("m1", true));
			const state = r.getState();
			expect(state.issues.get("i1")).toEqual({
				id: "i1",
				teamId: "t1",
				number: 1,
				title: "First",
				status: "done",
				projectId: null,
				cycleId: null,
				parentId: null,
				estimate: null,
				outboundExcluded: false,
				archivedAt: 100,
			});
			expect([...state.activeIssues.keys()]).toEqual(["i2"]);
			expect([...state.comments.keys()]).toEqual(["c2"]);
			// A pull request that links an issue the replica still holds whole stays.
			expect([...state.pullRequests.keys()]).toEqual(["pr2"]);

			// The server's ops leave the replica the same, and the prediction replays over them.
			applyOps(r, [
				put(9, { ...issue, description: "Details", status: "done", archivedAt: 90, version: 9 }),
				{ version: 10, entity: "comment", id: "c1", op: "delete" },
				{ version: 11, entity: "pullRequest", id: "pr1", op: "delete" },
			]);
			expect(r.getState().issues.get("i1")).toEqual({ ...state.issues.get("i1"), archivedAt: 90 });
			expect([...r.getState().comments.keys()]).toEqual(["c2"]);
			expect([...r.getState().pullRequests.keys()]).toEqual(["pr2"]);
		});

		it("leaves restoring to the server, which sends the issue back whole", () => {
			const r = replica();
			applyOps(r, [put(3, { ...issue, status: "done", archivedAt: 50, version: 3 })]);
			r.addPending(archive("m1", false));
			// The slim row cannot become a whole issue until the server sends one.
			expect(r.getState().issues.get("i1")).toMatchObject({ archivedAt: 50 });
			expect(r.getState().activeIssues.has("i1")).toBe(false);

			applyOps(r, [
				put(4, { ...issue, description: "Details", status: "done", version: 4 }),
				{ version: 5, entity: "comment", id: "c1", op: "put", data: comment("c1", "i1") },
			]);
			expect(r.getState().activeIssues.get("i1")).toMatchObject({
				description: "Details",
				archivedAt: null,
			});
			expect([...r.getState().comments.keys()]).toEqual(["c1"]);
		});

		it("replays over the server's archived issue without changing it", () => {
			const r = replica();
			applyOps(r, [put(3, { ...issue, status: "done", version: 3 })]);
			r.addPending(archive("m1", true));
			applyOps(r, [put(4, { ...issue, status: "done", archivedAt: 50, version: 4 })]);
			expect(r.getState().issues.get("i1")?.archivedAt).toBe(50);
		});

		it("leaves edits to an archived issue to the server, which holds it whole", () => {
			const r = replica();
			applyOps(r, [put(3, { ...issue, status: "done", archivedAt: 50, version: 3 })]);
			const before = r.getState().issues.get("i1");
			r.addPending(
				pending("m1", {
					name: "issue.update",
					args: { id: "i1", baseVersion: 3, patch: { status: "in_progress" } },
				}),
				pending("m2", { name: "issue.addLabel", args: { id: "i1", labelId: "l1" } }),
				pending("m3", {
					name: "comment.create",
					args: { id: "c1", issueId: "i1", body: "Never shown" },
				}),
			);
			expect(r.getState().issues.get("i1")).toBe(before);
			expect(r.getState().comments.size).toBe(0);
		});

		it("moves an archived issue's slim row along with what it links to", () => {
			const r = replica();
			const project = {
				id: "p1",
				name: "Launch",
				description: null,
				status: "started",
				leadId: null,
				targetDate: null,
				createdAt: 3,
				updatedAt: 3,
			} as const;
			const owner = {
				id: "alice",
				name: "Alice",
				email: "alice@example.com",
				image: null,
				role: "owner" as const,
				proposes: [],
				removedAt: null,
			};
			applyOps(r, [
				{ version: 3, entity: "member", id: "alice", op: "put", data: owner },
				{ version: 4, entity: "project", id: "p1", op: "put", data: project },
				put(5, { ...issue, status: "done", projectId: "p1", archivedAt: 50, version: 5 }),
			]);
			r.addPending(pending("m1", { name: "project.delete", args: { id: "p1" } }));
			expect(r.getState().issues.get("i1")).toMatchObject({ projectId: null, archivedAt: 50 });
			expect(r.getState().issues.get("i1")).not.toHaveProperty("updatedAt");
		});
	});

	describe("intake", () => {
		const request = { ...issue, intake: true, version: 3 };
		const accept = (id: string, status?: string) =>
			pending(id, { name: "issue.accept", args: { id: "i1", ...(status && { status }) } });
		const decline = (id: string) =>
			pending(id, {
				name: "issue.decline",
				args: { id: "i1", reply: { id: "c1", body: "Not for now" } },
			});

		it("predicts filing a request", () => {
			const r = replica();
			r.addPending(
				pending("m1", {
					name: "issue.create",
					args: { ...issue, id: "i2", description: null, sortOrder: "a2", intake: true },
				}),
			);
			expect(r.getState().activeIssues.get("i2")?.intake).toBe(true);
		});

		it("predicts accepting a request, into an open status only", () => {
			const r = replica();
			applyOps(r, [put(3, request)]);
			r.addPending(accept("m1", "done"));
			expect(r.getState().activeIssues.get("i1")?.intake).toBe(true);
			r.addPending(accept("m2", "in_progress"));
			expect(r.getState().issues.get("i1")).toMatchObject({
				intake: false,
				status: "in_progress",
			});
		});

		it("predicts declining with a reply, and replays over the server's result unchanged", () => {
			const r = replica();
			applyOps(r, [put(3, request)]);
			r.addPending(decline("m1"));
			expect(r.getState().issues.get("i1")).toMatchObject({ intake: false, status: "canceled" });
			expect(r.getState().comments.get("c1")).toMatchObject({
				issueId: "i1",
				authorId: "alice",
				body: "Not for now",
			});

			applyOps(r, [put(4, { ...request, intake: false, status: "canceled", version: 4 })]);
			expect(r.getState().issues.get("i1")).toMatchObject({ status: "canceled", version: 4 });
		});

		it("leaves an agent's decision to the server to refuse", () => {
			const r = replica();
			applyOps(r, [
				put(3, request),
				{
					version: 4,
					entity: "member",
					id: "alice",
					op: "put",
					data: {
						id: "alice",
						name: "Alice",
						email: "alice@example.com",
						image: null,
						role: "agent",
						proposes: [],
						removedAt: null,
					},
				},
			]);
			r.addPending(accept("m1"), decline("m2"));
			expect(r.getState().activeIssues.get("i1")?.intake).toBe(true);
			expect(r.getState().comments.has("c1")).toBe(false);
		});

		it("predicts turning a team's request form off, and leaves its new link to the server", () => {
			const r = replica();
			applyOps(r, [
				{
					version: 3,
					entity: "team",
					id: "t1",
					op: "put",
					data: { ...team, intakeForm: true },
				},
			]);
			const turn = (id: string, intakeForm: boolean) =>
				pending(id, { name: "team.update", args: { id: "t1", patch: { intakeForm } } });
			r.addPending(turn("m1", true));
			expect(r.getState().teams.get("t1")?.intakeForm).toBe(true);
			r.addPending(turn("m2", false));
			expect(r.getState().teams.get("t1")?.intakeForm).toBe(false);
			// The link itself never reaches the replica: only the server knows it.
			expect(r.getState().teams.get("t1")).not.toHaveProperty("intakeFormKey");
		});

		it("predicts that a request is never closed but by declining it", () => {
			const r = replica();
			applyOps(r, [put(3, request)]);
			r.addPending(
				pending("m1", {
					name: "issue.create",
					args: { ...issue, id: "i2", description: null, status: "done", intake: true },
				}),
				pending("m2", {
					name: "issue.update",
					args: { id: "i1", baseVersion: 3, patch: { status: "canceled" } },
				}),
			);
			expect(r.getState().issues.has("i2")).toBe(false);
			expect(r.getState().issues.get("i1")).toMatchObject({ status: "backlog", intake: true });
		});

		it("predicts that a change to the workflow that closes a request declines it", () => {
			const r = replica();
			applyOps(r, [
				put(3, request),
				put(4, { ...request, id: "i2", number: 2, status: "todo" }),
				{
					version: 5,
					entity: "member",
					id: "alice",
					op: "put",
					data: {
						id: "alice",
						name: "Alice",
						email: "alice@example.com",
						image: null,
						role: "admin",
						proposes: [],
						removedAt: null,
					},
				},
			]);
			r.addPending(
				pending("m1", {
					name: "status.update",
					args: { teamId: "t1", key: "backlog", patch: { category: "canceled" } },
				}),
				pending("m2", {
					name: "status.delete",
					args: { teamId: "t1", key: "todo", moveTo: "done" },
				}),
			);
			expect(r.getState().activeIssues.get("i1")?.intake).toBe(false);
			expect(r.getState().issues.get("i2")).toMatchObject({ status: "done", intake: false });
		});

		it("predicts accepting an agent's proposed decision on a request", () => {
			const r = replica();
			const proposal = (id: string, change: Proposal["change"]): Op => ({
				version: 4,
				entity: "proposal",
				id,
				op: "put",
				data: { id, issueId: "i1", agentId: "bot", change, createdAt: 1, updatedAt: 1 },
			});
			applyOps(r, [
				put(3, request),
				proposal("p1", { type: "intake", accepted: false, status: null, reply: "No" }),
			]);
			r.addPending(pending("m1", { name: "proposal.accept", args: { id: "p1" } }));
			expect(r.getState().issues.get("i1")).toMatchObject({ intake: false, status: "canceled" });
			expect(r.getState().proposals.has("p1")).toBe(false);
		});

		it("predicts that a request is not archived", () => {
			const r = replica();
			applyOps(r, [put(3, { ...request, status: "done" })]);
			r.addPending(pending("m1", { name: "issue.archive", args: { id: "i1", archived: true } }));
			expect(r.getState().issues.get("i1")?.archivedAt).toBeNull();
		});
	});

	describe("templates", () => {
		const bug: Label = { id: "bug", name: "Bug", color: "#e5484d", createdAt: 1, updatedAt: 1 };
		const bob: Member = {
			id: "bob",
			name: "Bob",
			email: "bob@example.com",
			image: null,
			role: "member",
			proposes: [],
			removedAt: null,
		};
		const withTeamStuff = () => {
			const r = new Replica("alice");
			r.reset({ ...snapshot, labels: [bug], members: [bob] });
			return r;
		};
		const fields = {
			teamId: "t1",
			name: "Bug report",
			title: "Bug: ",
			description: null,
			priority: 2 as const,
			labelIds: ["bug"],
			assigneeId: "bob",
			repeat: null as TemplateRepeat | null,
		};
		const create = (id: string, args: Partial<typeof fields> & { id: string }) =>
			pending(id, { name: "template.create", args: { ...fields, ...args } });
		const template = (version: number, data: IssueTemplate): Op => ({
			version,
			entity: "template",
			id: data.id,
			op: "put",
			data,
		});

		it("predicts creating, changing and deleting one, and replays over the server's row", () => {
			const r = withTeamStuff();
			r.addPending(create("m1", { id: "tp1", labelIds: ["bug", "bug"] }));
			expect(r.getState().templates.get("tp1")).toEqual({
				id: "tp1",
				...fields,
				nextOn: null,
				createdAt: 100,
				updatedAt: 100,
			});

			// The server's row wins, and replaying the create over it changes nothing.
			applyOps(r, [
				template(3, { id: "tp1", ...fields, nextOn: null, createdAt: 50, updatedAt: 50 }),
			]);
			expect(r.getState().templates.get("tp1")?.createdAt).toBe(50);

			r.addPending(
				pending("m2", { name: "template.update", args: { id: "tp1", patch: { name: "Bug" } } }),
			);
			expect(r.getState().templates.get("tp1")).toMatchObject({ name: "Bug", title: "Bug: " });
			r.addPending(pending("m3", { name: "template.delete", args: { id: "tp1" } }));
			expect(r.getState().templates.has("tp1")).toBe(false);
		});

		it("skips what the server would refuse", () => {
			const r = withTeamStuff();
			r.addPending(create("m1", { id: "tp1" }));
			r.addPending(create("m2", { id: "tp2", name: "BUG REPORT" }));
			r.addPending(create("m3", { id: "tp3", name: "Other", teamId: "nope" }));
			r.addPending(create("m4", { id: "tp4", name: "Other", labelIds: ["nope"] }));
			r.addPending(create("m5", { id: "tp5", name: "Other", assigneeId: "nobody" }));
			expect([...r.getState().templates.keys()]).toEqual(["tp1"]);

			const left = new Replica("alice");
			left.reset({ ...snapshot, labels: [bug], members: [{ ...bob, removedAt: 5 }] });
			left.addPending(create("m1", { id: "tp1" }));
			expect(left.getState().templates.size).toBe(0);
		});

		it("predicts a schedule's next day, and skips one with no title to give its issues", () => {
			const r = withTeamStuff();
			// The clock reads 100 ms: January 1, 1970.
			const weekly = { every: 1, unit: "week" as const, startsOn: "2026-11-03", timeZone: "UTC" };
			r.addPending(create("m1", { id: "tp1", repeat: weekly }));
			expect(r.getState().templates.get("tp1")?.nextOn).toBe("2026-11-03");

			// Started a week before today, it falls on today.
			const started = { ...weekly, startsOn: "1969-12-25" };
			r.addPending(
				pending("m2", { name: "template.update", args: { id: "tp1", patch: { repeat: started } } }),
			);
			expect(r.getState().templates.get("tp1")?.nextOn).toBe("1970-01-01");
			r.addPending(
				pending("m3", { name: "template.update", args: { id: "tp1", patch: { title: " " } } }),
			);
			expect(r.getState().templates.get("tp1")?.title).toBe("Bug: ");
			r.addPending(
				pending("m4", { name: "template.update", args: { id: "tp1", patch: { repeat: null } } }),
			);
			expect(r.getState().templates.get("tp1")).toMatchObject({ repeat: null, nextOn: null });

			r.addPending(create("m5", { id: "tp2", name: "Other", title: "", repeat: weekly }));
			expect(r.getState().templates.has("tp2")).toBe(false);
		});

		it("predicts that deleting a label takes it off templates", () => {
			const r = withTeamStuff();
			r.addPending(create("m1", { id: "tp1" }));
			r.addPending(pending("m2", { name: "label.delete", args: { id: "bug" } }));
			expect(r.getState().templates.get("tp1")?.labelIds).toEqual([]);
		});
	});

	describe("statuses", () => {
		const alice = (role: Member["role"]): Member => ({
			id: "alice",
			name: "Alice",
			email: "alice@example.com",
			image: null,
			role,
			proposes: [],
			removedAt: null,
		});
		const create = (id: string, key: string, name: string) =>
			pending(id, {
				name: "status.create",
				args: { teamId: "t1", key, name, category: "started", color: null, sortOrder: "a2" },
			});

		it("predicts an admin's changes to a team's statuses, and leaves anyone else's to the server", () => {
			const r = replica();
			applyOps(r, [
				{ version: 3, entity: "member", id: "alice", op: "put", data: alice("member") },
			]);
			r.addPending(create("m1", "qa", "QA"));
			expect(r.getState().statuses.has("t1/qa")).toBe(false);

			applyOps(r, [{ version: 4, entity: "member", id: "alice", op: "put", data: alice("admin") }]);
			expect(r.getState().statuses.get("t1/qa")).toMatchObject({
				teamId: "t1",
				key: "qa",
				name: "QA",
				category: "started",
				removedAt: null,
			});

			r.addPending(
				// Names are unique in a team, ignoring case.
				create("m2", "qa_2", "qa"),
				pending("m3", {
					name: "status.update",
					args: { teamId: "t1", key: "qa", patch: { name: "Quality" } },
				}),
				// Done is the team's only completed status, so it stays one.
				pending("m4", {
					name: "status.update",
					args: { teamId: "t1", key: "done", patch: { category: "started" } },
				}),
			);
			const statuses = r.getState().statuses;
			expect(statuses.has("t1/qa_2")).toBe(false);
			expect(statuses.get("t1/qa")?.name).toBe("Quality");
			expect(statuses.get("t1/done")?.category).toBe("completed");
		});

		it("predicts that removing a status moves its issues, and keeps the key", () => {
			const r = replica();
			applyOps(r, [
				{ version: 3, entity: "member", id: "alice", op: "put", data: alice("admin") },
				put(4, { ...issue, status: "in_review", version: 4 }),
			]);
			r.addPending(
				pending("m1", {
					name: "status.delete",
					args: { teamId: "t1", key: "in_review", moveTo: "in_progress" },
				}),
				// The last completed status cannot go.
				pending("m2", {
					name: "status.delete",
					args: { teamId: "t1", key: "done", moveTo: "canceled" },
				}),
			);
			const state = r.getState();
			expect(state.statuses.get("t1/in_review")?.removedAt).toBe(100);
			expect(state.issues.get("i1")?.status).toBe("in_progress");
			expect(state.statuses.get("t1/done")?.removedAt).toBeNull();

			// A removed key is never used again.
			r.addPending(create("m3", "in_review", "Review"));
			expect(r.getState().statuses.get("t1/in_review")?.removedAt).toBe(100);
		});

		it("predicts a new issue in its team's first live status, and no removed one", () => {
			const r = replica();
			const args = {
				teamId: "t1",
				title: "New",
				description: null,
				priority: 0 as const,
				assigneeId: null,
				projectId: null,
				cycleId: null,
				parentId: null,
				startDate: null,
				dueDate: null,
				estimate: null,
				labelIds: [],
				sortOrder: "a1",
			};
			r.addPending(pending("m1", { name: "issue.create", args: { ...args, id: "i2" } }));
			expect(r.getState().issues.get("i2")?.status).toBe("backlog");

			const backlog = r.getState().statuses.get("t1/backlog");
			if (!backlog) throw new Error("No backlog status");
			applyOps(r, [
				{
					version: 3,
					entity: "status",
					id: backlog.id,
					op: "put",
					data: { ...backlog, removedAt: 3 },
				},
				put(4, { ...issue, status: "todo", version: 4 }),
			]);
			r.addPending(
				pending("m2", { name: "issue.create", args: { ...args, id: "i3" } }),
				pending("m3", { name: "issue.create", args: { ...args, id: "i4", status: "backlog" } }),
				pending("m4", {
					name: "issue.update",
					args: { id: "i1", baseVersion: 4, patch: { status: "backlog" } },
				}),
			);
			const issues = r.getState().issues;
			expect(issues.get("i3")?.status).toBe("todo");
			expect(issues.has("i4")).toBe(false);
			expect(issues.get("i1")?.status).toBe("todo");
		});
	});

	describe("inbox", () => {
		const item: InboxItem = {
			id: privateId("i1", "alice"),
			issueId: "i1",
			memberId: "alice",
			event: { type: "assigned" },
			actorId: "bob",
			unread: 2,
			updatedAt: 50,
			snoozedUntil: null,
			archivedAt: null,
		};
		const alice = (role: Member["role"]): Member => ({
			id: "alice",
			name: "Alice",
			email: "alice@example.com",
			image: null,
			role,
			proposes: [],
			removedAt: null,
		});
		const withItem = (role: Member["role"] = "member") => {
			const r = new Replica("alice");
			r.reset({ ...snapshot, members: [alice(role)], inbox: [item] });
			return r;
		};
		const update = (
			seen: number,
			patch: { read?: boolean; archived?: boolean; snoozedUntil?: number | null },
		) =>
			pending("m1", {
				name: "inbox.update",
				args: { items: [{ issueId: "i1", seen }], patch },
			});

		it("predicts reading, archiving and snoozing, and replays over the server's result", () => {
			const r = withItem();
			r.addPending(update(50, { archived: true, snoozedUntil: 500 }));
			const predicted = r.getState().inbox.get(item.id);
			expect(predicted).toMatchObject({ unread: 0, archivedAt: 100, snoozedUntil: 500 });

			applyOps(r, [
				{
					version: 3,
					entity: "inbox",
					id: item.id,
					op: "put",
					data: { ...item, unread: 0, archivedAt: 90, snoozedUntil: 500 },
				},
			]);
			expect(r.getState().inbox.get(item.id)).toMatchObject({ archivedAt: 90, snoozedUntil: 500 });
		});

		it("leaves news the person has not seen unread, and unreads on request", () => {
			const r = withItem();
			r.addPending(update(49, { read: true, archived: true }));
			expect(r.getState().inbox.get(item.id)).toEqual(item);
			r.removePending("m1");

			r.reset({ ...snapshot, members: [alice("member")], inbox: [{ ...item, unread: 0 }] });
			r.addPending(update(0, { read: false }));
			expect(r.getState().inbox.get(item.id)?.unread).toBe(1);
		});

		it("predicts following a team's intake and stopping, replayed over the server's result", () => {
			const follow = (following: boolean) =>
				pending("m1", { name: "team.followIntake", args: { teamId: "t1", following } });
			const r = withItem();
			r.addPending(follow(true));
			expect(r.getState().teams.get("t1")?.intakeFollowers).toEqual(["alice"]);

			applyOps(r, [
				{
					version: 3,
					entity: "team",
					id: "t1",
					op: "put",
					data: { ...team, intakeFollowers: ["bob", "alice"] },
				},
			]);
			expect(r.getState().teams.get("t1")?.intakeFollowers).toEqual(["bob", "alice"]);

			r.removePending("m1");
			r.addPending(follow(false));
			expect(r.getState().teams.get("t1")?.intakeFollowers).toEqual(["bob"]);
		});

		it("predicts no following for agents, or for a team it does not have", () => {
			const agent = withItem("agent");
			agent.addPending(
				pending("m1", { name: "team.followIntake", args: { teamId: "t1", following: true } }),
			);
			expect(agent.getState().teams.get("t1")?.intakeFollowers).toEqual([]);

			const r = withItem();
			r.addPending(
				pending("m1", { name: "team.followIntake", args: { teamId: "none", following: true } }),
			);
			expect(r.getState().teams.has("none")).toBe(false);
		});

		it("predicts that opening a way in follows the intake, and a new link does not", () => {
			const open = (patch: { intakeForm?: boolean; intakeEmail?: boolean }) =>
				pending("m1", { name: "team.update", args: { id: "t1", patch } });
			for (const patch of [{ intakeForm: true }, { intakeEmail: true }]) {
				const r = withItem();
				r.addPending(open(patch));
				expect(r.getState().teams.get("t1")?.intakeFollowers).toEqual(["alice"]);
			}

			const renewed = new Replica("alice");
			renewed.reset({
				...snapshot,
				members: [alice("owner")],
				teams: [{ ...team, intakeForm: true, intakeEmail: true }],
			});
			renewed.addPending(open({ intakeForm: true, intakeEmail: true }));
			expect(renewed.getState().teams.get("t1")?.intakeFollowers).toEqual([]);

			const closing = withItem();
			closing.addPending(open({ intakeForm: false }));
			expect(closing.getState().teams.get("t1")?.intakeFollowers).toEqual([]);

			const already = new Replica("alice");
			already.reset({
				...snapshot,
				members: [alice("owner")],
				teams: [{ ...team, intakeForm: true, intakeFollowers: ["alice"] }],
			});
			already.addPending(open({ intakeEmail: true }));
			expect(already.getState().teams.get("t1")?.intakeFollowers).toEqual(["alice"]);
		});

		it("predicts subscribing, but nothing for agents", () => {
			const r = withItem();
			r.addPending(
				pending("m1", { name: "issue.subscribe", args: { issueId: "i1", subscribed: false } }),
			);
			expect(r.getState().subscriptions.get(privateId("i1", "alice"))).toMatchObject({
				subscribed: false,
				memberId: "alice",
			});

			const agent = withItem("agent");
			agent.addPending(
				pending("m1", { name: "issue.subscribe", args: { issueId: "i1", subscribed: true } }),
			);
			expect(agent.getState().subscriptions.size).toBe(0);
		});
	});

	describe("cycles", () => {
		const cycle = (id: string, fields: Partial<Cycle> = {}): Cycle => ({
			id,
			teamId: "t1",
			number: 1,
			name: null,
			startsOn: "2026-11-02",
			endsOn: "2026-11-15",
			completedAt: null,
			createdAt: 3,
			updatedAt: 3,
			...fields,
		});
		const putCycle = (version: number, data: Cycle): Op => ({
			version,
			entity: "cycle",
			id: data.id,
			op: "put",
			data,
		});
		const move = (id: string, cycleId: string | null) =>
			pending(id, { name: "issue.update", args: { id: "i1", baseVersion: 2, patch: { cycleId } } });

		it("keeps a team's cycle settings without the start day, which only the server uses", () => {
			const r = replica();
			r.addPending(
				pending("m1", {
					name: "team.update",
					args: {
						id: "t1",
						patch: { cycles: { weeks: 2, timeZone: "Europe/Istanbul", startsOn: "2026-11-02" } },
					},
				}),
			);
			expect(r.getState().teams.get("t1")?.cycles).toEqual({
				weeks: 2,
				timeZone: "Europe/Istanbul",
			});
			r.addPending(
				pending("m2", { name: "team.update", args: { id: "t1", patch: { cycles: null } } }),
			);
			expect(r.getState().teams.get("t1")?.cycles).toBeNull();
		});

		it("predicts an issue joining a cycle of its team that has not completed, and no other", () => {
			const r = replica();
			applyOps(r, [
				putCycle(3, cycle("c1")),
				putCycle(4, cycle("c0", { number: 0, completedAt: 3 })),
				putCycle(5, cycle("ops-1", { teamId: "t2" })),
			]);
			r.addPending(move("m1", "c0"), move("m2", "ops-1"), move("m3", "missing"));
			expect(r.getState().issues.get("i1")?.cycleId).toBeNull();

			r.addPending(move("m4", "c1"));
			expect(r.getState().issues.get("i1")?.cycleId).toBe("c1");
			r.addPending(move("m5", null));
			expect(r.getState().issues.get("i1")?.cycleId).toBeNull();
		});

		it("predicts naming a cycle", () => {
			const r = replica();
			applyOps(r, [putCycle(3, cycle("c1"))]);
			r.addPending(
				pending("m1", { name: "cycle.update", args: { id: "c1", patch: { name: "Launch" } } }),
			);
			expect(r.getState().cycles.get("c1")?.name).toBe("Launch");
			expect(r.snapshot().cycles[0]?.name).toBeNull();
		});
	});

	describe("projects", () => {
		const person = (id: string, role: Member["role"]): Member => ({
			id,
			name: id,
			email: `${id}@example.com`,
			image: null,
			role,
			proposes: [],
			removedAt: null,
		});
		const project: Project = {
			id: "p1",
			name: "Launch",
			description: null,
			status: "planned",
			leadId: null,
			targetDate: null,
			createdAt: 3,
			updatedAt: 3,
		};
		const putMember = (version: number, member: Member): Op => ({
			version,
			entity: "member",
			id: member.id,
			op: "put",
			data: member,
		});
		const putProject = (version: number, data: Project): Op => ({
			version,
			entity: "project",
			id: data.id,
			op: "put",
			data,
		});
		const create = pending("m1", {
			name: "project.create",
			args: {
				id: "p1",
				name: "Launch",
				description: null,
				status: "planned",
				leadId: null,
				targetDate: null,
			},
		});

		it("predicts creating and updating a project, and replays them over the server's result", () => {
			const r = replica();
			r.addPending(
				create,
				pending("m2", {
					name: "project.update",
					args: { id: "p1", patch: { status: "started", targetDate: "2026-12-31" } },
				}),
			);
			expect(r.getState().projects.get("p1")).toMatchObject({
				name: "Launch",
				status: "started",
				targetDate: "2026-12-31",
			});

			// The server has applied both; the acks have not arrived yet.
			const confirmed = { ...project, status: "started" as const, targetDate: "2026-12-31" };
			applyOps(r, [putProject(3, project), putProject(4, confirmed)]);
			expect(r.getState().projects.get("p1")).toMatchObject({ ...confirmed, updatedAt: 100 });
			r.removePending("m1");
			r.removePending("m2");
			expect(r.getState().projects.get("p1")).toEqual(confirmed);
			expect(r.snapshot().projects).toEqual([confirmed]);
		});

		it("rolls a project back when its mutation is removed", () => {
			const r = replica();
			r.addPending(create);
			expect(r.getState().projects.has("p1")).toBe(true);
			r.removePending("m1");
			expect(r.getState().projects.has("p1")).toBe(false);
		});

		it("leaves what the server would refuse to the server", () => {
			const r = replica();
			applyOps(r, [
				putMember(3, person("alice", "member")),
				putMember(4, person("bot", "agent")),
				putProject(5, project),
			]);
			r.addPending(
				pending("m1", {
					name: "project.create",
					args: {
						id: "p2",
						name: "Led by an agent",
						description: null,
						status: "planned",
						leadId: "bot",
						targetDate: null,
					},
				}),
				pending("m2", { name: "project.update", args: { id: "p1", patch: { leadId: "ghost" } } }),
				pending("m3", { name: "project.delete", args: { id: "p1" } }),
				pending("m4", {
					name: "issue.update",
					args: { id: "i1", baseVersion: 2, patch: { projectId: "missing" } },
				}),
			);
			expect(r.getState().projects.has("p2")).toBe(false);
			expect(r.getState().projects.get("p1")?.leadId).toBeNull();
			// Only admins delete projects.
			expect(r.getState().projects.has("p1")).toBe(true);
			expect(r.getState().issues.get("i1")?.projectId).toBeNull();
		});

		it("predicts an issue's project, and that deleting the project clears it", () => {
			const r = replica();
			applyOps(r, [putMember(3, person("alice", "admin")), putProject(4, project)]);
			r.addPending(
				pending("m1", {
					name: "issue.update",
					args: { id: "i1", baseVersion: 2, patch: { projectId: "p1" } },
				}),
				pending("m2", {
					name: "issue.create",
					args: {
						id: "i2",
						teamId: "t1",
						title: "In the project",
						description: null,
						status: "backlog",
						priority: 0,
						assigneeId: null,
						projectId: "p1",
						cycleId: null,
						parentId: null,
						startDate: null,
						dueDate: null,
						estimate: null,
						labelIds: [],
						sortOrder: "a1",
					},
				}),
			);
			expect(r.getState().issues.get("i1")?.projectId).toBe("p1");
			expect(r.getState().issues.get("i2")?.projectId).toBe("p1");

			r.addPending(pending("m3", { name: "project.delete", args: { id: "p1" } }));
			expect(r.getState().projects.has("p1")).toBe(false);
			expect(r.getState().issues.get("i1")?.projectId).toBeNull();
			expect(r.getState().issues.get("i2")?.projectId).toBeNull();
		});

		it("leaves a new issue in an unknown project to the server", () => {
			const r = replica();
			r.addPending(
				pending("m1", {
					name: "issue.create",
					args: {
						id: "i2",
						teamId: "t1",
						title: "Nowhere",
						description: null,
						status: "backlog",
						priority: 0,
						assigneeId: null,
						projectId: "unknown",
						cycleId: null,
						parentId: null,
						startDate: null,
						dueDate: null,
						estimate: null,
						labelIds: [],
						sortOrder: "a1",
					},
				}),
			);
			expect(r.getState().issues.has("i2")).toBe(false);
		});

		it("predicts accepting a proposed project", () => {
			const r = replica();
			applyOps(r, [
				putProject(3, project),
				{
					version: 4,
					entity: "proposal",
					id: "pr1",
					op: "put",
					data: {
						id: "pr1",
						issueId: "i1",
						agentId: "bot",
						change: { type: "project", to: "p1" },
						createdAt: 4,
						updatedAt: 4,
					},
				},
			]);
			r.addPending(pending("m1", { name: "proposal.accept", args: { id: "pr1" } }));
			expect(r.getState().issues.get("i1")?.projectId).toBe("p1");
			expect(r.getState().proposals.size).toBe(0);
		});
	});

	it("predicts accepting and dismissing proposals, and replays them over the server's result", () => {
		const r = replica();
		const label = { id: "l1", name: "Bug", color: "#e5484d", createdAt: 3, updatedAt: 3 };
		const proposal = (id: string, change: Proposal["change"]): Op => ({
			version: 0,
			entity: "proposal",
			id,
			op: "put",
			data: { id, issueId: "i1", agentId: "bot", change, createdAt: 4, updatedAt: 4 },
		});
		applyOps(r, [
			{ version: 3, entity: "label", id: "l1", op: "put", data: label },
			{ ...proposal("p1", { type: "status", to: "done" }), version: 4 },
			{ ...proposal("p2", { type: "label", labelId: "l1", added: true }), version: 5 },
			{ ...proposal("p3", { type: "priority", to: 1 }), version: 6 },
		]);

		r.addPending(
			pending("m1", { name: "proposal.accept", args: { id: "p1" } }),
			pending("m2", { name: "proposal.accept", args: { id: "p2" } }),
			pending("m3", { name: "proposal.dismiss", args: { id: "p3" } }),
		);
		expect(r.getState().issues.get("i1")).toMatchObject({
			status: "done",
			labelIds: ["l1"],
			priority: 0,
		});
		expect(r.getState().proposals.size).toBe(0);

		// The server has decided all three; the acks have not arrived yet.
		applyOps(r, [
			put(7, { ...issue, status: "done", version: 7 }),
			{ version: 8, entity: "proposal", id: "p1", op: "delete" },
			put(9, { ...issue, status: "done", labelIds: ["l1"], version: 9 }),
			{ version: 10, entity: "proposal", id: "p2", op: "delete" },
			{ version: 11, entity: "proposal", id: "p3", op: "delete" },
		]);
		expect(r.getState().issues.get("i1")).toMatchObject({ status: "done", labelIds: ["l1"] });
		expect(r.getState().proposals.size).toBe(0);
	});

	it("only replaces state with newer snapshots when asked to", () => {
		const r = replica();
		r.reset({ ...snapshot, version: 1, issues: [] }, { onlyIfNewer: true });
		expect(r.getState().issues.size).toBe(1);
		r.reset({ ...snapshot, version: 1, issues: [] });
		expect(r.getState().issues.size).toBe(0);
		expect(r.version).toBe(1);
	});

	it("notifies subscribers on every change", () => {
		const r = replica();
		let calls = 0;
		const unsubscribe = r.subscribe(() => calls++);
		r.addPending(pending("m1", { name: "issue.delete", args: { id: "i1" } }));
		r.addPending(pending("m1", { name: "issue.delete", args: { id: "i1" } }));
		r.removePending("m1");
		unsubscribe();
		applyOps(r, [put(3, issue)]);
		expect(calls).toBe(2);
	});
});

it("R13: a source and its signal survive snapshot, delta and IndexedDB reload", async () => {
	const source: Source = {
		id: "source-1",
		name: "Guard",
		product: "guard",
		teamId: team.id,
		lowestSeverity: "high",
		assigneeId: null,
		closeWhenCleared: false,
		linkOrigins: [],
		paused: false,
		lastHeardAt: 1,
	};
	const signal: Signal = {
		id: "signal-1",
		kind: "alert",
		key: "build",
		sourceId: source.id,
		type: null,
		subject: null,
		severity: "high",
		state: "open",
		url: null,
		issueId: issue.id,
		reopens: 0,
		firstAt: 1,
		changedAt: 1,
		progress: null,
		startedAt: null,
		endedAt: null,
		executor: null,
		agentName: null,
		waitReason: null,
		waitDetail: null,
		lastContactAt: null,
		attemptNo: null,
		repository: null,
	};
	const store = replica();
	store.reset({ ...snapshot, sources: [source], signals: [signal] });
	expect(store.getState().sources.get(source.id)).toEqual(source);
	expect(store.getState().signals.get(signal.id)).toEqual(signal);

	const key = crypto.randomUUID();
	const persistence = await openIdbPersistence(key);
	await persistence.replace(store.snapshot());
	const clear: Op = {
		version: snapshot.version + 1,
		entity: "signal",
		op: "put",
		id: signal.id,
		data: { ...signal, state: "cleared", changedAt: 2 },
	};
	await persistence.applyOps([clear], clear.version);
	await persistence.close();
	const reopened = await openIdbPersistence(key);
	const { snapshot: saved } = await reopened.load();
	if (!saved) throw new Error("Missing persisted replica");
	store.reset(saved);
	expect(store.getState().sources.get(source.id)).toEqual(source);
	expect(store.getState().signals.get(signal.id)).toEqual(clear.data);
	await reopened.close();
});
