import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
	type IssueUndoField,
	MUTATION_ID_RETENTION_MS,
	type MutationArgs,
	type MutationInput,
} from "@gateweave/track-protocol";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { expect, it, vi } from "vitest";
import migrations from "../drizzle/migrations";
import { type MemberProfile, moveWorkspace } from "../src";
import * as schema from "../src/db/schema";
import { DELIVERY_RETENTION_MS, pruneDeliveries } from "../src/webhooks";
import { freshWorkspace, TestClient, type Workspace, whole } from "./client";

const owner: MemberProfile = {
	id: "owner",
	name: "Owner",
	email: "owner@example.com",
	image: null,
	role: "owner",
};
const agent: MemberProfile = {
	...owner,
	id: "triage",
	name: "Triage",
	email: "triage@example.com",
	role: "agent",
};
const ISSUE_ID = "issue-1";
const human: MemberProfile = { ...owner, id: "human", role: "member" };

function undo(activityId: string, issueId = ISSUE_ID) {
	return { name: "activity.undo", args: { activityId, issueId } } satisfies MutationInput;
}

function batch(...activityIds: string[]) {
	return {
		name: "activity.undoBatch",
		args: { issueId: ISSUE_ID, activityIds },
	} satisfies MutationInput;
}

/** Records the bodies a webhook receiver gets; finished deliveries no longer store them. */
function webhookReceiver() {
	const bodies: string[] = [];
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		bodies.push(await new Request(input, init).text());
		return new Response(null, { status: 204 });
	});
	return { fetch, bodies };
}

it("restores priority and estimate together with the same human write stamp", async () => {
	const { workspace, update, ok } = await setup();
	expect(await update(agent, "both-fields", { priority: 1, estimate: 5 })).toMatchObject({
		ok: true,
	});
	const priority = await target(workspace, "priority");
	const estimate = await target(workspace, "estimate");
	await ok(owner, "restore-both", batch(estimate.id, priority.id));
	const { issue } = await stored(workspace, "restore-both");
	expect(issue).toMatchObject({ priority: 3, estimate: null });
	expect(issue?.fieldStamps).toMatchObject({
		priority: { version: issue?.version, clientId: "client-owner" },
		estimate: { version: issue?.version, clientId: "client-owner" },
	});
	const summary = (await workspace.snapshot(owner)).activities.find(
		(row) => row.change.type === "undoBatch",
	);
	expect(summary).toMatchObject({
		actorId: owner.id,
		change: {
			type: "undoBatch",
			activityIds: [priority.id, estimate.id],
			fields: { priority: "restored", estimate: "restored" },
		},
	});
});

it("restores the estimate independently when the priority journal expires", async () => {
	const { workspace, update, ok } = await setup();
	expect(await update(agent, "old-priority", { priority: 1 })).toMatchObject({ ok: true });
	expect(await update(agent, "fresh-estimate", { estimate: 5 })).toMatchObject({ ok: true });
	const priority = await target(workspace, "priority");
	const estimate = await target(workspace, "estimate");
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		db.update(schema.appliedMutations)
			.set({ at: Date.now() - MUTATION_ID_RETENTION_MS - 1 })
			.where(eq(schema.appliedMutations.id, "old-priority"))
			.run();
	});
	await ok(owner, "restore-fresh", batch(priority.id, estimate.id));
	expect((await stored(workspace, "restore-fresh")).issue).toMatchObject({
		priority: 1,
		estimate: null,
	});
	const summary = (await workspace.snapshot(owner)).activities.find(
		(row) => row.change.type === "undoBatch",
	);
	expect(summary?.change).toEqual({
		type: "undoBatch",
		activityIds: [estimate.id],
		fields: { priority: "expired", estimate: "restored" },
	});
});

it("restores a consecutive agent priority chain once and leaves both original rows", async () => {
	const { workspace, ok, update } = await setup();
	await ok(agent, "batch-a", {
		name: "issue.update",
		args: {
			id: ISSUE_ID,
			baseVersion: (await stored(workspace, "batch-a")).issue?.version ?? 0,
			patch: { priority: 1 },
		},
	});
	const first = await target(workspace, "priority");
	await ok(agent, "batch-b", {
		name: "issue.update",
		args: {
			id: ISSUE_ID,
			baseVersion: (await stored(workspace, "batch-b")).issue?.version ?? 0,
			patch: { priority: 2 },
		},
	});
	const second = await target(workspace, "priority");
	const result = await ok(owner, "batch-undo", batch(first.id, second.id));
	expect((await stored(workspace, "batch-undo")).issue?.priority).toBe(3);
	const history = (await workspace.snapshot(owner)).activities;
	expect(history.find((row) => row.change.type === "undoBatch")?.change).toEqual({
		type: "undoBatch",
		activityIds: [second.id, first.id],
		fields: { priority: "restored" },
	});
	expect(history.map((row) => row.id)).toEqual(expect.arrayContaining([first.id, second.id]));
	expect(
		await workspace.mutate(owner, "client-owner", "batch-undo", batch(first.id, second.id)),
	).toEqual(result);
	expect(
		await workspace.mutate(agent, "client-owner", "batch-undo", batch(first.id, second.id)),
	).toMatchObject({ ok: false, reason: "forbidden" });
	// A later id with the same selected originals cannot restore them again.
	expect(await update(agent, "batch-after", { estimate: 5 })).toMatchObject({ ok: true });
	expect(
		await workspace.mutate(owner, "client-owner", "batch-again", batch(first.id, second.id)),
	).toMatchObject({ ok: false, reason: "conflict" });
});

it("rejects incomplete chains and agent callers before applying a batch", async () => {
	const { workspace, ok } = await setup();
	const write = async (id: string, priority: 1 | 2 | 3) => {
		const version = (await stored(workspace, id)).issue?.version ?? 0;
		await ok(agent, id, {
			name: "issue.update",
			args: { id: ISSUE_ID, baseVersion: version, patch: { priority } },
		});
		return target(workspace, "priority");
	};
	const first = await write("chain-1", 1);
	await write("chain-2", 2);
	const third = await write("chain-3", 3);
	expect(
		await workspace.mutate(owner, "client-owner", "missing-link", batch(first.id, third.id)),
	).toMatchObject({ ok: false, reason: "conflict" });
	expect(
		await workspace.mutate(owner, "client-owner", "missing-target", batch(first.id, "missing")),
	).toMatchObject({ ok: false, reason: "not_found" });
	expect(
		await workspace.mutate(agent, "client-triage", "forbidden-batch", batch(first.id, third.id)),
	).toMatchObject({ ok: false, reason: "forbidden" });
	expect((await stored(workspace, "missing-link")).issue?.priority).toBe(3);
});

it("does not infer a missing predecessor link from public activity order", async () => {
	const { workspace, ok } = await setup();
	const write = async (id: string, priority: 1 | 2) => {
		await ok(agent, id, {
			name: "issue.update",
			args: {
				id: ISSUE_ID,
				baseVersion: (await stored(workspace, id)).issue?.version ?? 0,
				patch: { priority },
			},
		});
		return target(workspace, "priority");
	};
	const first = await write("old-link", 1);
	const second = await write("new-link", 2);
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		const row = db
			.select()
			.from(schema.agentIssueEdits)
			.where(eq(schema.agentIssueEdits.mutationId, "new-link"))
			.get();
		if (!row?.edit.priority) throw new Error("Missing journal entry");
		const { previousStamp: _previousStamp, ...priority } = row.edit.priority;
		db.update(schema.agentIssueEdits)
			.set({ edit: { ...row.edit, priority } })
			.where(eq(schema.agentIssueEdits.mutationId, "new-link"))
			.run();
	});
	expect(
		await workspace.mutate(
			owner,
			"client-owner",
			"missing-predecessor",
			batch(first.id, second.id),
		),
	).toMatchObject({ ok: false, reason: "conflict" });
	expect((await stored(workspace, "missing-predecessor")).issue?.priority).toBe(2);
});

it("commits a safe estimate when priority is stale and links only the restored original", async () => {
	const { workspace, ok } = await setup();
	await ok(agent, "both-fields", {
		name: "issue.update",
		args: {
			id: ISSUE_ID,
			baseVersion: (await stored(workspace, "both-fields")).issue?.version ?? 0,
			patch: { priority: 1, estimate: 5 },
		},
	});
	const priority = await target(workspace, "priority");
	const estimate = await target(workspace, "estimate");
	await ok(owner, "human-priority", {
		name: "issue.update",
		args: {
			id: ISSUE_ID,
			baseVersion: (await stored(workspace, "human-priority")).issue?.version ?? 0,
			patch: { priority: 2 },
		},
	});
	await ok(owner, "human-priority-back", {
		name: "issue.update",
		args: {
			id: ISSUE_ID,
			baseVersion: (await stored(workspace, "human-priority-back")).issue?.version ?? 0,
			patch: { priority: 1 },
		},
	});
	await ok(owner, "partial-batch", batch(priority.id, estimate.id));
	expect((await stored(workspace, "partial-batch")).issue).toMatchObject({
		priority: 1,
		estimate: null,
	});
	const history = (await workspace.snapshot(owner)).activities;
	expect(history.find((row) => row.change.type === "undoBatch")?.change).toEqual({
		type: "undoBatch",
		activityIds: [estimate.id],
		fields: { priority: "stale", estimate: "restored" },
	});
	expect(history.find((row) => row.id === priority.id)?.undoUntil).toEqual(expect.any(Number));
});

it("rejects a net no-change chain without marking its originals reverted", async () => {
	const { workspace, ok } = await setup();
	const write = async (id: string, priority: 1 | 3) => {
		await ok(agent, id, {
			name: "issue.update",
			args: {
				id: ISSUE_ID,
				baseVersion: (await stored(workspace, id)).issue?.version ?? 0,
				patch: { priority },
			},
		});
		return target(workspace, "priority");
	};
	const first = await write("round-out", 1);
	const second = await write("round-back", 3);
	expect(
		await workspace.mutate(owner, "client-owner", "no-change-batch", batch(first.id, second.id)),
	).toMatchObject({ ok: false, reason: "invalid" });
	expect(
		(await workspace.snapshot(owner)).activities.find((row) => row.change.type === "undoBatch"),
	).toBeUndefined();
	expect((await stored(workspace, "no-change-batch")).issue?.priority).toBe(3);
});

it("rejects mixed agents and cross-issue targets", async () => {
	const { workspace, ok } = await setup();
	const otherAgent = { ...agent, id: "other-agent", name: "Other agent" };
	await workspace.syncMember(otherAgent);
	await ok(agent, "agent-one", {
		name: "issue.update",
		args: {
			id: ISSUE_ID,
			baseVersion: (await stored(workspace, "agent-one")).issue?.version ?? 0,
			patch: { priority: 1 },
		},
	});
	const first = await target(workspace, "priority");
	await ok(otherAgent, "agent-two", {
		name: "issue.update",
		args: {
			id: ISSUE_ID,
			baseVersion: (await stored(workspace, "agent-two")).issue?.version ?? 0,
			patch: { estimate: 5 },
		},
	});
	const second = await target(workspace, "estimate");
	expect(
		await workspace.mutate(owner, "client-owner", "mixed-batch", batch(first.id, second.id)),
	).toMatchObject({ ok: false, reason: "invalid" });
	await ok(agent, "other-issue", {
		name: "issue.create",
		args: { id: "issue-2", teamId: "team-1", title: "Other", sortOrder: "a1" },
	});
	await ok(agent, "other-edit", {
		name: "issue.update",
		args: { id: "issue-2", baseVersion: 0, patch: { priority: 2 } },
	});
	const other = (await workspace.snapshot(owner)).activities.find(
		(row) => row.issueId === "issue-2" && row.change.type === "priority",
	);
	if (!other) throw new Error("Missing other activity");
	expect(
		await workspace.mutate(owner, "client-owner", "cross-issue", batch(first.id, other.id)),
	).toMatchObject({ ok: false, reason: "not_found" });
});

async function target(workspace: Workspace, field: IssueUndoField) {
	const activity = (await workspace.snapshot(owner)).activities
		.filter((row) => row.change.type === field)
		.at(-1);
	if (!activity) throw new Error(`No ${field} activity`);
	return activity;
}

it("keeps an agent creator's first draft rename out of Activity", async () => {
	const { workspace, update } = await setup();
	expect(await update(agent, "draft-rename", { title: "Working title" })).toMatchObject({
		ok: true,
	});
	const draft = await workspace.snapshot(owner);
	expect(draft.issues[0]?.title).toBe("Working title");
	expect(draft.activities).toEqual([]);

	expect(await update(agent, "triage", { priority: 1 })).toMatchObject({ ok: true });
	expect(await update(agent, "tracked-rename", { title: "Reviewed title" })).toMatchObject({
		ok: true,
	});
	expect(await target(workspace, "title")).toMatchObject({
		change: { type: "title", from: "Working title", to: "Reviewed title" },
		undoUntil: expect.any(Number),
	});
});

it("restores a direct agent title edit as a person and keeps the original Activity", async () => {
	const { workspace, update, ok } = await setup(owner);
	await workspace.syncMember(human);
	expect(await update(agent, "rename", { title: "Renamed by Triage" })).toMatchObject({ ok: true });
	const original = await target(workspace, "title");
	const written = await stored(workspace, "rename");
	const stamp = { version: written.issue?.version, clientId: "client-triage" };
	expect(written.issue?.fieldStamps.title).toEqual(stamp);
	expect(written.journal[0]?.edit).toEqual({
		version: stamp.version,
		title: { before: "Triage me", after: "Renamed by Triage", previousStamp: null },
	});
	expect(original).toMatchObject({
		actorId: agent.id,
		change: { type: "title", from: "Triage me", to: "Renamed by Triage" },
		undoVersion: stamp.version,
		undoUntil: expect.any(Number),
	});
	expect(whole((await workspace.snapshot(owner)).issues[0]).undoFieldVersions?.title).toBe(
		stamp.version,
	);
	expect(await workspace.issues({ text: "Renamed", limit: 10 })).toHaveLength(1);

	await ok(human, "undo-title", undo(original.id));
	const restored = (await stored(workspace, "undo-title")).issue;
	expect(restored?.title).toBe("Triage me");
	expect(restored?.fieldStamps.title).toEqual({
		version: restored?.version,
		clientId: "client-human",
	});
	expect(await workspace.issues({ text: "Renamed", limit: 10 })).toEqual([]);
	expect(await workspace.issues({ text: "Triage me", limit: 10 })).toHaveLength(1);
	expect((await workspace.snapshot(owner)).activities).toEqual([
		original,
		expect.objectContaining({
			actorId: human.id,
			undoOfActivityId: original.id,
			change: { type: "title", from: "Renamed by Triage", to: "Triage me" },
		}),
	]);
});

it.each([false, true])(
	"undoes independent fields in a title chain batch (human rewrite: %s)",
	async (rewrite) => {
		const { workspace, update, ok } = await setup(owner);
		await workspace.syncMember(human);
		expect(await update(agent, "first-title", { title: "First title", estimate: 5 })).toMatchObject(
			{
				ok: true,
			},
		);
		const first = await target(workspace, "title");
		const estimate = await target(workspace, "estimate");
		const firstStamp = (await stored(workspace, "first-title")).issue?.fieldStamps.title;
		expect(
			await update(agent, "second-title", { title: "Second title", priority: 1 }),
		).toMatchObject({
			ok: true,
		});
		const second = await target(workspace, "title");
		const priority = await target(workspace, "priority");
		const written = await stored(workspace, "second-title");
		const secondIssue = written.issue;
		if (!secondIssue) throw new Error("Missing issue");
		expect(written.journal.find((row) => row.mutationId === "second-title")?.edit.title).toEqual({
			before: "First title",
			after: "Second title",
			previousStamp: firstStamp,
		});
		if (rewrite) {
			await ok(human, "human-away", {
				name: "issue.update",
				args: { id: ISSUE_ID, baseVersion: secondIssue.version, patch: { title: "Human title" } },
			});
			const away = (await stored(workspace, "human-away")).issue;
			if (!away) throw new Error("Missing issue");
			await ok(human, "human-back", {
				name: "issue.update",
				args: {
					id: ISSUE_ID,
					baseVersion: away.version,
					patch: { title: "Second title" },
				},
			});
		}
		const beforeUndo = (await stored(workspace, "second-title")).issue;
		expect(beforeUndo?.title).toBe("Second title");
		if (rewrite) {
			expect(beforeUndo?.fieldStamps.title).toEqual({
				version: beforeUndo?.version,
				clientId: "client-human",
			});
		}
		await ok(human, "undo-chain", batch(first.id, priority.id, second.id, estimate.id));
		const issue = (await stored(workspace, "undo-chain")).issue;
		expect(issue).toMatchObject({
			title: rewrite ? "Second title" : "Triage me",
			priority: 3,
			estimate: null,
		});
		const undoStamp = { version: issue?.version, clientId: "client-human" };
		expect(issue?.fieldStamps).toMatchObject({
			title: rewrite ? beforeUndo?.fieldStamps.title : undoStamp,
			priority: undoStamp,
			estimate: undoStamp,
		});
		const history = (await workspace.snapshot(owner)).activities;
		expect(history).toEqual(expect.arrayContaining([first, second, priority, estimate]));
		expect(history.find((row) => row.change.type === "undoBatch")).toMatchObject({
			actorId: human.id,
			change: {
				type: "undoBatch",
				activityIds: rewrite
					? [priority.id, estimate.id]
					: [priority.id, estimate.id, second.id, first.id],
				fields: {
					title: rewrite ? "stale" : "restored",
					priority: "restored",
					estimate: "restored",
				},
			},
		});
		const inverse = history.find(
			(row) =>
				row.actorId === human.id && row.change.type === "title" && row.change.to === "Triage me",
		);
		if (rewrite) {
			expect(inverse).toBeUndefined();
		} else {
			expect(inverse?.change).toEqual({ type: "title", from: "Second title", to: "Triage me" });
		}
	},
);

async function setup(creator: MemberProfile = agent) {
	const workspace = freshWorkspace();
	await workspace.syncMember(owner);
	await workspace.syncMember(agent);
	const save = (member: MemberProfile, mutationId: string, mutation: MutationInput) =>
		workspace.mutate(member, `client-${member.id}`, mutationId, mutation);
	const ok = async (member: MemberProfile, mutationId: string, mutation: MutationInput) => {
		const result = await save(member, mutationId, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await ok(owner, "create-team", {
		name: "team.create",
		args: { id: "team-1", key: "ENG", name: "Engineering" },
	});
	const created = await ok(creator, "create-issue", {
		name: "issue.create",
		args: { id: ISSUE_ID, teamId: "team-1", title: "Triage me", sortOrder: "a0", priority: 3 },
	});
	const update = (
		member: MemberProfile,
		id: string,
		patch: MutationArgs<"issue.update">["patch"],
	) =>
		save(member, id, {
			name: "issue.update",
			args: { id: ISSUE_ID, baseVersion: created.version, patch },
		});
	return { workspace, ok, update, baseVersion: created.version };
}

function stored(workspace: Workspace, mutationId: string) {
	return runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		return {
			issue: db.select().from(schema.issues).where(eq(schema.issues.id, ISSUE_ID)).get(),
			applied: db
				.select()
				.from(schema.appliedMutations)
				.where(eq(schema.appliedMutations.id, mutationId))
				.get(),
			journal: db.select().from(schema.agentIssueEdits).all(),
		};
	});
}

it("records both changed fields and their direct stamp once across retries", async () => {
	const { workspace, update } = await setup();
	const result = await update(agent, "edit", { priority: 1, estimate: 5 });
	expect(result.ok).toBe(true);
	const written = await stored(workspace, "edit");
	const version = written.issue?.version;
	const clientId = written.applied?.clientId;
	expect(typeof version).toBe("number");
	expect(clientId).toBe(`client-${agent.id}`);
	expect(written.issue?.fieldStamps).toMatchObject({
		priority: { version, clientId },
		estimate: { version, clientId },
	});
	expect(written.journal).toEqual([
		{
			mutationId: "edit",
			agentMemberId: agent.id,
			issueId: ISSUE_ID,
			edit: {
				version,
				priority: { before: 3, after: 1, previousStamp: null },
				estimate: { before: null, after: 5, previousStamp: null },
			},
		},
	]);
	expect(await update(agent, "edit", { priority: 1, estimate: 5 })).toEqual(result);
	expect(await stored(workspace, "edit")).toEqual(written);
});

it.each([
	{
		field: "priority",
		first: { priority: 1 },
		second: { priority: 2 },
		away: { priority: 3 },
	},
	{
		field: "estimate",
		first: { estimate: 5 },
		second: { estimate: 3 },
		away: { estimate: null },
	},
] as const)(
	"records the actual previous $field writer across consecutive and intervening edits",
	async ({ field, first, second, away }) => {
		const { workspace, ok } = await setup();
		await workspace.syncMember(human);
		const write = async (
			member: MemberProfile,
			id: string,
			patch: MutationArgs<"issue.update">["patch"],
		) => {
			const before = (await stored(workspace, id)).issue;
			if (!before) throw new Error("Missing issue");
			await ok(member, id, {
				name: "issue.update",
				args: { id: ISSUE_ID, baseVersion: before.version, patch },
			});
			return stored(workspace, id);
		};
		const firstWrite = await write(agent, "first", first);
		const firstStamp = firstWrite.issue?.fieldStamps[field];
		expect(firstStamp).toEqual({
			version: firstWrite.issue?.version,
			clientId: `client-${agent.id}`,
		});
		expect(
			firstWrite.journal.find((row) => row.mutationId === "first")?.edit[field]?.previousStamp,
		).toBeNull();
		const secondWrite = await write(agent, "second", second);
		const secondEdit = secondWrite.journal.find((row) => row.mutationId === "second")?.edit[field];
		expect(secondEdit).toMatchObject({ before: first[field], previousStamp: firstStamp });
		const humanAway = await write(human, "human-away", away);
		const humanBack = await write(human, "human-back", second);
		expect(humanAway.journal).toHaveLength(2);
		expect(humanBack.journal).toHaveLength(2);
		const humanStamp = humanBack.issue?.fieldStamps[field];
		expect(humanStamp).toEqual({
			version: humanBack.issue?.version,
			clientId: `client-${human.id}`,
		});
		const thirdWrite = await write(agent, "third", first);
		const thirdEdit = thirdWrite.journal.find((row) => row.mutationId === "third")?.edit[field];
		expect(thirdEdit).toMatchObject({
			before: second[field],
			after: first[field],
			previousStamp: humanStamp,
		});
		expect(humanStamp).not.toEqual(secondWrite.issue?.fieldStamps[field]);
	},
);

it("uses an older journal row without a previous stamp for single-action undo", async () => {
	const { workspace, update, ok } = await setup();
	expect(await update(agent, "old", { priority: 1 })).toMatchObject({ ok: true });
	const activity = await target(workspace, "priority");
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		const row = db
			.select()
			.from(schema.agentIssueEdits)
			.where(eq(schema.agentIssueEdits.mutationId, "old"))
			.get();
		if (!row?.edit.priority) throw new Error("Missing priority journal item");
		const { previousStamp: _previousStamp, ...priority } = row.edit.priority;
		db.update(schema.agentIssueEdits)
			.set({ edit: { ...row.edit, priority } })
			.where(eq(schema.agentIssueEdits.mutationId, "old"))
			.run();
	});
	expect((await stored(workspace, "old")).journal[0]?.edit.priority).toEqual({
		before: 3,
		after: 1,
	});
	expect(await ok(owner, "undo-old", undo(activity.id))).toMatchObject({ ok: true });
	expect((await stored(workspace, "undo-old")).issue?.priority).toBe(3);
});

it("keeps no journal for creation, human edits, no-ops, other fields or fully rejected edits", async () => {
	const { workspace, update } = await setup();
	expect(await update(owner, "human", { priority: 2 })).toMatchObject({ ok: true });
	expect(await update(agent, "noop", { estimate: null })).toMatchObject({ ok: true });
	expect(await update(agent, "title-noop", { title: "Triage me" })).toMatchObject({ ok: true });
	expect(await update(agent, "description", { description: "New description" })).toMatchObject({
		ok: true,
	});
	expect(await update(agent, "conflict", { priority: 1 })).toMatchObject({
		ok: false,
		reason: "conflict",
	});
	expect(await stored(workspace, "conflict")).toMatchObject({
		issue: { priority: 2, estimate: null, title: "Triage me", description: "New description" },
		applied: undefined,
		journal: [],
	});
});

it("records only the estimate when the priority conflicts", async () => {
	const { workspace, update } = await setup();
	expect(await update(owner, "human", { priority: 2 })).toMatchObject({ ok: true });
	expect(await update(agent, "partial", { priority: 1, estimate: 5 })).toMatchObject({ ok: true });
	expect((await target(workspace, "estimate")).undoUntil).toEqual(expect.any(Number));
	const written = await stored(workspace, "partial");
	expect(written.issue).toMatchObject({ priority: 2, estimate: 5 });
	expect(written.journal).toEqual([
		{
			mutationId: "partial",
			agentMemberId: agent.id,
			issueId: ISSUE_ID,
			edit: {
				version: written.issue?.version,
				estimate: { before: null, after: 5, previousStamp: null },
			},
		},
	]);
});

it("records only the estimate when priority becomes a proposal", async () => {
	const { workspace, ok, update } = await setup();
	await ok(owner, "configure-agent", {
		name: "agent.update",
		args: { id: agent.id, patch: { proposes: ["priority"] } },
	});
	expect(await update(agent, "partial", { priority: 1, estimate: 5 })).toMatchObject({
		ok: true,
		proposed: [{ change: { type: "priority", to: 1 } }],
	});
	const estimate = await target(workspace, "estimate");
	expect(estimate.undoUntil).toBeUndefined();
	expect(
		await workspace.mutate(owner, "owner-client", "undo-proposed", undo(estimate.id)),
	).toMatchObject({ ok: false, reason: "not_found" });
	const [proposal] = await workspace.proposals(ISSUE_ID);
	if (!proposal) throw new Error("Missing priority proposal");
	const written = await stored(workspace, "partial");
	expect(written.issue).toMatchObject({ priority: 3, estimate: 5 });
	expect(written.journal).toEqual([
		{
			mutationId: "partial",
			agentMemberId: agent.id,
			issueId: ISSUE_ID,
			edit: {
				version: written.issue?.version,
				estimate: { before: null, after: 5, previousStamp: null },
			},
		},
	]);
	await ok(owner, "accept-proposal", { name: "proposal.accept", args: { id: proposal.id } });
	expect(await stored(workspace, "partial")).toMatchObject({
		issue: { priority: 1, estimate: 5 },
		journal: written.journal,
	});
});

it("keeps the original write when a rule edits the same field", async () => {
	const { workspace, ok, update } = await setup();
	await ok(owner, "create-rule", {
		name: "rule.create",
		args: {
			id: "rule-1",
			name: "Restore priority",
			trigger: { kind: "issue.updated", fields: ["priority"] },
			conditions: [{ kind: "priority", is: 1 }],
			actions: [{ kind: "setPriority", priority: 3 }],
		},
	});
	expect(await update(agent, "edit", { priority: 1, estimate: 5 })).toMatchObject({ ok: true });
	const history = (await workspace.snapshot(owner)).activities;
	expect(history.filter(({ change }) => change.type === "priority")).toHaveLength(2);
	expect(history.every(({ undoUntil }) => undoUntil === undefined)).toBe(true);
	const written = await stored(workspace, "edit");
	const direct = written.issue?.fieldStamps.estimate;
	const derived = written.issue?.fieldStamps.priority;
	expect(direct).toMatchObject({ clientId: `client-${agent.id}` });
	expect(derived?.version).toBeGreaterThan(direct?.version ?? Infinity);
	expect(written.issue).toMatchObject({ priority: 3, estimate: 5 });
	expect(written.journal).toEqual([
		{
			mutationId: "edit",
			agentMemberId: agent.id,
			issueId: ISSUE_ID,
			edit: {
				version: direct?.version,
				priority: { before: 3, after: 1, previousStamp: null },
				estimate: { before: null, after: 5, previousStamp: null },
			},
		},
	]);
});

it("keeps an original with a committed rule firing outside undo even when the action is a no-op", async () => {
	const { workspace, ok, update } = await setup();
	await ok(owner, "create-rule", {
		name: "rule.create",
		args: {
			id: "rule-1",
			name: "Keep priority",
			trigger: { kind: "issue.updated", fields: ["priority"] },
			conditions: [],
			actions: [{ kind: "setPriority", priority: 1 }],
		},
	});
	expect(await update(agent, "edit", { priority: 1 })).toMatchObject({ ok: true });
	const snapshot = await workspace.snapshot(owner);
	expect(snapshot.ruleLogs).toEqual([expect.objectContaining({ kind: "fired" })]);
	expect(snapshot.activities).toEqual([
		expect.objectContaining({ actorId: agent.id, change: { type: "priority", from: 3, to: 1 } }),
	]);
	expect(snapshot.activities[0]?.undoUntil).toBeUndefined();
});

it("coalesces direct edits when a matching rule only logs skipped conditions", async () => {
	const { workspace, ok, update } = await setup();
	await ok(owner, "create-rule", {
		name: "rule.create",
		args: {
			id: "rule-1",
			name: "Urgent priority",
			trigger: { kind: "issue.updated", fields: ["priority"] },
			conditions: [{ kind: "priority", is: 2 }],
			actions: [{ kind: "setPriority", priority: 1 }],
		},
	});
	const watcher = await TestClient.live(workspace, human, "human-browser");
	const before = (await workspace.snapshot(owner)).version;
	expect(await update(agent, "out", { priority: 1 })).toMatchObject({
		ok: true,
		version: before + 3,
	});
	const original = await target(workspace, "priority");
	expect(original.undoUntil).toBeUndefined();
	expect(await update(agent, "back", { priority: 3 })).toMatchObject({
		ok: true,
		version: before + 6,
	});
	const deletion = await watcher.op((op) => op.entity === "activity" && op.op === "delete");
	expect(deletion).toMatchObject({ id: original.id, version: before + 5 });
	const snapshot = await workspace.snapshot(owner);
	expect(snapshot.activities).toEqual([]);
	expect(snapshot.ruleLogs).toEqual([
		expect.objectContaining({ kind: "skipped", detail: "conditions" }),
		expect.objectContaining({ kind: "skipped", detail: "conditions" }),
	]);
	expect(await update(agent, "unmatched", { estimate: 5 })).toMatchObject({ ok: true });
	expect((await target(workspace, "estimate")).undoUntil).toEqual(expect.any(Number));
	expect((await workspace.snapshot(owner)).ruleLogs).toEqual(snapshot.ruleLogs);
	watcher.close();
});

it("drops the journal with the retained mutation id", async () => {
	const { workspace, update } = await setup();
	expect(await update(agent, "expire", { priority: 1 })).toMatchObject({ ok: true });
	expect(await update(agent, "keep", { priority: 2 })).toMatchObject({ ok: true });
	const expired = await stored(workspace, "expire");
	const kept = await stored(workspace, "keep");
	expect(expired.journal).toHaveLength(2);
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		db.update(schema.appliedMutations)
			.set({ at: Date.now() - MUTATION_ID_RETENTION_MS - 1 })
			.where(eq(schema.appliedMutations.id, "expire"))
			.run();
		db.run(sql`delete from meta where key = 'compaction_due'`);
		return state.storage.setAlarm(Date.now());
	});
	expect(await runDurableObjectAlarm(workspace)).toBe(true);
	expect(await stored(workspace, "expire")).toMatchObject({
		applied: undefined,
		issue: kept.issue,
	});
	expect(await stored(workspace, "keep")).toMatchObject({
		applied: kept.applied,
		journal: [expect.objectContaining({ mutationId: "keep" })],
	});
});

it("rolls back the issue, mutation id and journal when the journal insert fails", async () => {
	const { workspace, update, baseVersion } = await setup();
	expect(await update(agent, "first", { priority: 2 })).toMatchObject({ ok: true });
	const before = await stored(workspace, "edit");
	const snapshotBefore = await workspace.snapshot(owner);
	expect(before.applied).toBeUndefined();
	expect(before.journal).toHaveLength(1);
	await runInDurableObject(workspace, (_, state) => {
		state.storage.sql.exec(`
			create trigger stop_agent_edit before insert on agent_issue_edits
			begin select raise(abort, 'test journal write failed'); end
		`);
	});
	// Catch inside the object so Workerd does not report the injected fault as an unhandled RPC rejection.
	await runInDurableObject(workspace, async (instance) => {
		await expect(
			instance.mutate(agent, `client-${agent.id}`, "edit", {
				name: "issue.update",
				args: { id: ISSUE_ID, baseVersion, patch: { priority: 1, estimate: 5 } },
			}),
		).rejects.toThrow("test journal write failed");
	});
	expect(await stored(workspace, "edit")).toEqual(before);
	expect(await workspace.snapshot(owner)).toEqual(snapshotBefore);
	await runInDurableObject(workspace, (_, state) => {
		state.storage.sql.exec("drop trigger stop_agent_edit");
	});
	expect(await update(agent, "edit", { priority: 1, estimate: 5 })).toMatchObject({ ok: true });
	expect((await stored(workspace, "edit")).journal).toHaveLength(2);
});

it("migrates a workspace with existing issues and mutation ids", async () => {
	const { workspace, update } = await setup();
	const before = await stored(workspace, "create-issue");
	const migration = migrations.journal.entries.find(
		(entry) => entry.tag === "0044_agent_issue_edits",
	);
	if (!migration) throw new Error("Missing agent issue edits migration");
	await runInDurableObject(workspace, async (_, state) => {
		const db = drizzle(state.storage, { schema });
		db.run(sql`drop table agent_issue_edits`);
		db.run(sql`alter table activities drop column undo`);
		db.run(sql`alter table webhooks drop column secret_start`);
		db.run(sql`drop index requesters_reply_key_hash_idx`);
		db.run(sql`alter table requesters drop column reply_key_hash`);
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
		db.run(sql`alter table pull_requests drop column revision`);
		db.run(sql`alter table teams drop column time_zone`);
		db.run(sql`drop table status_boards`);
		db.run(sql`delete from __drizzle_migrations where created_at >= ${migration.when}`);
		await migrate(db, migrations);
	});
	expect(before.issue).toBeDefined();
	expect(before.applied).toBeDefined();
	expect(before.journal).toEqual([]);
	expect(await stored(workspace, "create-issue")).toEqual(before);
	expect(await update(agent, "edit", { estimate: 5 })).toMatchObject({ ok: true });
	expect((await stored(workspace, "edit")).journal).toHaveLength(1);
});

it("undoes each direct field independently, preserves history and retries the same mutation id", async () => {
	const { workspace, ok } = await setup();
	const watcher = await TestClient.live(workspace, human, "human-browser");
	const edit = await ok(agent, "private-original-mutation", {
		name: "issue.update",
		args: { id: ISSUE_ID, baseVersion: 0, patch: { priority: 1, estimate: 5 } },
	});
	const priority = await target(workspace, "priority");
	const estimate = await target(workspace, "estimate");
	expect(priority.undoUntil).toEqual(expect.any(Number));
	expect(estimate.undoUntil).toBe(priority.undoUntil);
	const originalIssue = whole((await workspace.snapshot(owner)).issues[0]);
	expect(priority.undoVersion).toBe(originalIssue.version);
	expect(estimate.undoVersion).toBe(originalIssue.version);
	expect(originalIssue.undoFieldVersions).toEqual({
		priority: priority.undoVersion,
		estimate: estimate.undoVersion,
	});
	const op = await watcher.op(
		(op) =>
			op.entity === "activity" &&
			op.op === "put" &&
			op.data.undoUntil !== undefined &&
			op.id === estimate.id,
	);
	expect(op.version).toBe(edit.version);
	expect(op).toMatchObject({ data: estimate });
	expect(JSON.stringify(watcher.ops())).not.toContain("private-original-mutation");
	expect(JSON.stringify(watcher.ops())).not.toContain("client-triage");
	expect(JSON.stringify(await workspace.snapshot(owner))).not.toContain(
		"private-original-mutation",
	);

	await ok(owner, "rename", {
		name: "issue.update",
		args: { id: ISSUE_ID, baseVersion: edit.version, patch: { title: "Keep this rename" } },
	});
	const renamed = whole((await workspace.snapshot(owner)).issues[0]);
	expect(renamed.undoFieldVersions).toEqual({
		...originalIssue.undoFieldVersions,
		title: renamed.version,
	});
	const ack = await watcher.apply(undo(priority.id), "undo-priority");
	expect(await watcher.apply(undo(priority.id), "undo-priority")).toEqual(ack);
	expect(await watcher.mutate(undo(priority.id), "try-again")).toMatchObject({
		type: "reject",
		reason: "conflict",
	});
	await ok(owner, "second-issue", {
		name: "issue.create",
		args: { id: "other-issue", teamId: "team-1", title: "Other issue", sortOrder: "b0" },
	});
	expect(await watcher.mutate(undo(estimate.id, "other-issue"))).toMatchObject({
		type: "reject",
		reason: "not_found",
	});
	expect(
		await workspace.mutate(agent, "agent-client", "attempt-undo", undo(estimate.id)),
	).toMatchObject({ ok: false, reason: "forbidden" });
	await watcher.apply(undo(estimate.id));
	const result = await workspace.snapshot(owner);
	expect(whole(result.issues.find(({ id }) => id === ISSUE_ID))).toMatchObject({
		priority: 3,
		estimate: null,
		title: "Keep this rename",
	});
	expect(result.activities).toEqual([
		priority,
		estimate,
		expect.objectContaining({
			change: { type: "title", from: "Triage me", to: "Keep this rename" },
		}),
		expect.objectContaining({
			actorId: human.id,
			undoOfActivityId: priority.id,
			change: { type: "priority", from: 1, to: 3 },
		}),
		expect.objectContaining({
			actorId: human.id,
			undoOfActivityId: estimate.id,
			change: { type: "estimate", from: 5, to: null },
		}),
	]);
	const reversal = result.activities.at(-1);
	if (!reversal) throw new Error("Missing reversal");
	await watcher.apply({
		name: "issue.update",
		args: { id: ISSUE_ID, baseVersion: result.version, patch: { estimate: 5 } },
	});
	expect((await workspace.snapshot(owner)).activities).toEqual([
		...result.activities,
		expect.objectContaining({ change: { type: "estimate", from: null, to: 5 } }),
	]);
	expect(await watcher.mutate(undo(reversal.id))).toMatchObject({
		type: "reject",
		reason: "not_found",
	});
	watcher.close();
});

it.each(["same", "different"])(
	"rejects an older edit after a %s client changes the field back",
	async (client) => {
		const { workspace, update } = await setup();
		expect(await update(agent, "first", { priority: 1 })).toMatchObject({ ok: true });
		const first = await target(workspace, "priority");
		const writer = client === "same" ? agent : owner;
		for (const priority of [2, 1] as const) {
			const before = await workspace.snapshot(owner);
			expect(
				await workspace.mutate(writer, `client-${writer.id}`, `to-${priority}`, {
					name: "issue.update",
					args: { id: ISSUE_ID, baseVersion: before.version, patch: { priority } },
				}),
			).toMatchObject({ ok: true });
		}
		const beforeUndo = await workspace.snapshot(owner);
		expect(beforeUndo.activities[0]).toEqual(first);
		const issue = whole(beforeUndo.issues[0]);
		expect(issue.priority).toBe(1);
		expect(issue.undoFieldVersions?.priority).toBeGreaterThan(first.undoVersion ?? Infinity);
		expect(
			await workspace.mutate(owner, "owner-client", "stale-undo", undo(first.id)),
		).toMatchObject({
			ok: false,
			reason: "conflict",
			message: "The priority changed after this edit",
		});
		expect(await workspace.snapshot(owner)).toEqual(beforeUndo);
		if (client === "same") {
			expect(beforeUndo.activities.map(({ change }) => change)).toEqual([
				{ type: "priority", from: 3, to: 1 },
				{ type: "priority", from: 1, to: 2 },
				{ type: "priority", from: 2, to: 1 },
			]);
		}
	},
);

it("restores an estimate cleared by an agent and retains both entries through archive and restore", async () => {
	const { workspace, ok } = await setup();
	await ok(owner, "set-estimate", {
		name: "issue.update",
		args: { id: ISSUE_ID, baseVersion: 0, patch: { estimate: 0, status: "done" } },
	});
	const { version } = await workspace.snapshot(owner);
	await ok(agent, "clear", {
		name: "issue.update",
		args: { id: ISSUE_ID, baseVersion: version, patch: { estimate: null } },
	});
	const cleared = await target(workspace, "estimate");
	expect(cleared.change).toEqual({ type: "estimate", from: 0, to: null });
	const { undoVersion, ...archivedOriginal } = cleared;
	expect(undoVersion).toEqual(expect.any(Number));
	const archive = (archived: boolean, id: string) =>
		ok(owner, id, { name: "issue.archive", args: { id: ISSUE_ID, archived } });
	await archive(true, "archive");
	expect(
		await workspace.mutate(owner, "owner-client", "archived-undo", undo(cleared.id)),
	).toMatchObject({ ok: false, reason: "invalid", message: expect.stringContaining("archive") });
	expect(await workspace.archivedIssuesPage(owner, { teamId: null })).toMatchObject({
		ok: true,
		value: { activities: expect.arrayContaining([archivedOriginal]) },
	});
	await archive(false, "restore");
	expect(await target(workspace, "estimate")).toEqual(cleared);
	await ok(owner, "undo-clear", undo(cleared.id));
	const snapshot = await workspace.snapshot(owner);
	expect(whole(snapshot.issues[0]).estimate).toBe(0);
	const reversal = await target(workspace, "estimate");
	expect(reversal.undoOfActivityId).toBe(cleared.id);
	await archive(true, "archive-again");
	expect(await workspace.archivedIssuesPage(owner, { teamId: null })).toMatchObject({
		ok: true,
		value: { activities: expect.arrayContaining([archivedOriginal, reversal]) },
	});
	await archive(false, "restore-again");
	await ok(owner, "delete", { name: "issue.delete", args: { id: ISSUE_ID } });
	expect(
		await workspace.mutate(owner, "owner-client", "deleted-undo", undo(cleared.id)),
	).toMatchObject({ ok: false, reason: "not_found", message: "Issue not found" });
});

it.each(["deadline", "compaction"])("reports an expired target after %s", async (expiry) => {
	const { workspace, update } = await setup();
	expect(await update(agent, "old", { estimate: 5 })).toMatchObject({ ok: true });
	const activity = await target(workspace, "estimate");
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		if (expiry === "deadline") {
			db.update(schema.activities)
				.set({ undo: { mutationId: "old", until: Date.now() - 1 } })
				.where(eq(schema.activities.id, activity.id))
				.run();
		} else {
			db.delete(schema.appliedMutations).where(eq(schema.appliedMutations.id, "old")).run();
		}
	});
	const before = await workspace.snapshot(owner);
	expect(
		await workspace.mutate(owner, "owner-client", "expired-undo", undo(activity.id)),
	).toMatchObject({
		ok: false,
		reason: "invalid",
		message: "The time to undo this edit has expired",
	});
	expect(await workspace.snapshot(owner)).toEqual(before);
});

it("does not offer undo for a mixed patch or retrofit legacy activity with a matching journal", async () => {
	const { workspace, update } = await setup(owner);
	expect(
		await update(agent, "mixed", {
			priority: 1,
			estimate: 5,
			title: "Also renamed",
			description: "Outside undo",
		}),
	).toMatchObject({ ok: true });
	const legacy = await target(workspace, "estimate");
	const legacyTitle = await target(workspace, "title");
	expect(legacy.undoUntil).toBeUndefined();
	expect(legacyTitle.undoUntil).toBeUndefined();
	const before = await stored(workspace, "mixed");
	expect(before.journal).toHaveLength(1);
	const migration = migrations.journal.entries.find((entry) => entry.tag === "0045_activity_undo");
	if (!migration) throw new Error("Missing undo migration");
	await runInDurableObject(workspace, async (_, state) => {
		const db = drizzle(state.storage, { schema });
		db.run(sql`alter table activities drop column undo`);
		db.run(sql`alter table webhooks drop column secret_start`);
		db.run(sql`drop index requesters_reply_key_hash_idx`);
		db.run(sql`alter table requesters drop column reply_key_hash`);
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
		db.run(sql`alter table pull_requests drop column revision`);
		db.run(sql`alter table teams drop column time_zone`);
		db.run(sql`drop table status_boards`);
		db.run(sql`delete from __drizzle_migrations where created_at >= ${migration.when}`);
		await migrate(db, migrations);
	});
	expect(await target(workspace, "estimate")).toEqual(legacy);
	expect(await target(workspace, "title")).toEqual(legacyTitle);
	expect(await stored(workspace, "mixed")).toEqual(before);
	expect(
		await workspace.mutate(owner, "owner-client", "undo-legacy", undo(legacy.id)),
	).toMatchObject({ ok: false, reason: "not_found" });
	expect(
		await workspace.mutate(owner, "owner-client", "undo-legacy-title", undo(legacyTitle.id)),
	).toMatchObject({ ok: false, reason: "not_found" });
});

it("never offers undo for an edit that queued a webhook, even after pruning the delivery", async () => {
	const { workspace, ok, update } = await setup();
	expect(await update(agent, "before-hook", { priority: 1 })).toMatchObject({ ok: true });
	const priority = await target(workspace, "priority");
	expect(priority.undoUntil).toEqual(expect.any(Number));
	const { fetch, bodies } = webhookReceiver();
	try {
		const hook = await workspace.createWebhook(
			owner,
			{ id: "test", slug: "test", origin: "https://track.test" },
			{
				url: "https://hooks.test/undo",
				teamId: null,
				agentId: null,
				events: ["issue.updated"],
			},
		);
		expect(hook.ok).toBe(true);
		expect(await update(agent, "delivered", { estimate: 5 })).toMatchObject({ ok: true });
		const edit = await stored(workspace, "delivered");
		await vi.waitFor(async () => {
			await runDurableObjectAlarm(workspace);
			const status = await runInDurableObject(workspace, (_, state) =>
				drizzle(state.storage, { schema })
					.select({ status: schema.webhookDeliveries.status })
					.from(schema.webhookDeliveries)
					.all()
					.map((row) => row.status),
			);
			expect(status).toEqual(["delivered"]);
		});
		expect(bodies).toHaveLength(1);
		expect(JSON.parse(bodies[0] ?? "")).toMatchObject({
			data: { version: edit.applied?.version },
		});
		await runInDurableObject(workspace, (_, state) => {
			const db = drizzle(state.storage, { schema });
			db.update(schema.webhookDeliveries)
				.set({ updatedAt: Date.now() - DELIVERY_RETENTION_MS - 1 })
				.run();
			pruneDeliveries(db, Date.now());
		});
		expect(await workspace.webhooks(owner)).toMatchObject({ ok: true, value: { deliveries: [] } });
		const activity = await target(workspace, "estimate");
		expect(activity.undoUntil).toBeUndefined();
		expect(
			await workspace.mutate(owner, "owner-client", "undo-delivered", undo(activity.id)),
		).toMatchObject({ ok: false, reason: "not_found" });
		const reversed = await ok(owner, "undo-before-hook", undo(priority.id));
		await vi.waitFor(async () => {
			await runDurableObjectAlarm(workspace);
			expect(bodies).toHaveLength(2);
		});
		expect(JSON.parse(bodies[1] ?? "")).toMatchObject({
			type: "issue.updated",
			data: {
				version: reversed.version,
				actor: { id: owner.id, type: "person" },
				issue: { priority: 3 },
				updatedFrom: { priority: 1 },
			},
		});
	} finally {
		fetch.mockRestore();
	}
});

it("coalesces direct edits that queue webhooks and preserves their payload versions", async () => {
	const { workspace, ok, baseVersion } = await setup();
	const { fetch, bodies } = webhookReceiver();
	const link = { id: "test", slug: "test", origin: "https://track.test" };
	const url = "https://hooks.test/updates";
	try {
		await ok(owner, "other-team", {
			name: "team.create",
			args: { id: "team-2", key: "OPS", name: "Operations" },
		});
		for (const input of [
			{ teamId: "team-2", agentId: null, events: ["issue.updated"] },
			{ teamId: null, agentId: null, events: ["issue.created"] },
			{ teamId: null, agentId: agent.id, events: ["issue.updated"] },
		] as const) {
			expect(
				await workspace.createWebhook(owner, link, { url, ...input, events: [...input.events] }),
			).toMatchObject({
				ok: true,
			});
		}
		await ok(agent, "eligible", {
			name: "issue.update",
			args: { id: ISSUE_ID, baseVersion, patch: { estimate: 5 } },
		});
		const eligible = await target(workspace, "estimate");
		expect(eligible.undoUntil).toEqual(expect.any(Number));
		const hook = await workspace.createWebhook(owner, link, {
			url,
			teamId: "team-1",
			agentId: null,
			events: ["issue.updated"],
		});
		expect(hook.ok).toBe(true);
		const update = (member: MemberProfile, id: string, priority: 1 | 3, baseVersion: number) =>
			ok(member, id, {
				name: "issue.update",
				args: { id: ISSUE_ID, baseVersion, patch: { priority } },
			});
		const before = (await workspace.snapshot(owner)).version;
		const first = await update(agent, "out", 1, before);
		const original = await target(workspace, "priority");
		expect(original.undoUntil).toBeUndefined();
		expect(
			await workspace.mutate(owner, "owner-client", "undo-ineligible", undo(original.id)),
		).toMatchObject({ ok: false, reason: "not_found" });
		const second = await update(agent, "back", 3, first.version);
		expect((await workspace.snapshot(owner)).activities).toEqual([eligible]);
		await vi.waitFor(async () => {
			await runDurableObjectAlarm(workspace);
			expect(bodies).toHaveLength(2);
		});
		const deliveries = bodies.map((body) => JSON.parse(body));
		expect(deliveries).toEqual(
			[
				[3, 1],
				[1, 3],
			].map(([from, to], index) =>
				expect.objectContaining({
					type: "issue.updated",
					data: expect.objectContaining({
						version: before + 2 * (index + 1),
						actor: { id: agent.id, name: agent.name, type: "agent" },
						issue: expect.objectContaining({ priority: to }),
						updatedFrom: { priority: from },
					}),
				}),
			),
		);
		expect([first.version, second.version]).toEqual([before + 2, before + 4]);
		const humanFirst = await update(owner, "human-out", 1, second.version);
		expect((await target(workspace, "priority")).undoUntil).toBeUndefined();
		await update(owner, "human-back", 3, humanFirst.version);
		expect((await workspace.snapshot(owner)).activities).toEqual([eligible]);
	} finally {
		fetch.mockRestore();
	}
});

it("keeps eligibility and reversal history through a workspace move", async () => {
	const { workspace, ok, update } = await setup();
	expect(await update(agent, "edit", { estimate: 3, priority: 1 })).toMatchObject({ ok: true });
	const estimate = await target(workspace, "estimate");
	const priority = await target(workspace, "priority");
	await ok(owner, "undo-estimate", undo(estimate.id));
	const before = await workspace.snapshot(owner);
	const destination = freshWorkspace();
	await moveWorkspace(workspace, destination, {
		label: "eu",
		record: async () => {},
		pageChars: 2000,
		retryMs: 1,
	});
	expect(await destination.snapshot(owner)).toEqual(before);
	expect(
		await destination.mutate(owner, "client-owner", "undo-priority", undo(priority.id)),
	).toMatchObject({ ok: true });
	expect(whole((await destination.snapshot(owner)).issues[0])).toMatchObject({
		estimate: null,
		priority: 3,
	});
});
