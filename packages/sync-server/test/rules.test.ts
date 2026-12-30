import { runInDurableObject } from "cloudflare:test";
import {
	type EntityName,
	MAX_LABELS_PER_ISSUE,
	MAX_RULE_DEPTH,
	type MutationInput,
	RULE_FIRES_PER_HOUR,
	ruleActorId,
} from "@gateweave/track-protocol";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";
import type { MemberProfile } from "../src";
import * as schema from "../src/db/schema";
import { freshWorkspace, type Workspace, whole } from "./client";

/** The oplog rows of one entity, as the workspace stores them. */
function oplogActors(workspace: Workspace, entity: EntityName, entityId: string) {
	return runInDurableObject(workspace, (_, state) =>
		drizzle(state.storage, { schema })
			.select({ actorId: schema.oplog.actorId })
			.from(schema.oplog)
			.where(and(eq(schema.oplog.entity, entity), eq(schema.oplog.entityId, entityId)))
			.all()
			.map((row) => row.actorId),
	);
}

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const bob: MemberProfile = { ...owner, id: "user-bob", name: "Bob", role: "member" };
const coder: MemberProfile = { ...owner, id: "user-coder", name: "Coder", role: "agent" };
const TEAM_ID = "team-1";

async function setup() {
	const workspace = freshWorkspace();
	for (const member of [owner, alice, bob, coder]) await workspace.syncMember(member);
	let n = 0;
	const as = (member: MemberProfile, mutation: MutationInput) =>
		workspace.mutate(member, `client-${member.id}`, `m-${++n}`, mutation);
	const ok = async (member: MemberProfile, mutation: MutationInput) => {
		const result = await as(member, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await ok(owner, { name: "team.create", args: { id: TEAM_ID, key: "ENG", name: "Engineering" } });
	await ok(owner, { name: "label.create", args: { id: "bug", name: "Bug", color: "#e5484d" } });
	const snapshot = () => workspace.snapshot(owner);
	const rules = async () => (await snapshot()).rules;
	const ruleLogs = async () => (await snapshot()).ruleLogs;
	const issue = async (id: string) => whole((await snapshot()).issues.find((row) => row.id === id));
	const createIssue = (id: string, extra: Record<string, unknown> = {}) =>
		ok(alice, {
			name: "issue.create",
			args: { id, teamId: TEAM_ID, title: `Issue ${id}`, sortOrder: "a0", ...extra },
		});
	return { workspace, as, ok, snapshot, rules, ruleLogs, issue, createIssue };
}

function assignOnBug(memberId: string) {
	return {
		name: "rule.create" as const,
		args: {
			id: "rule-1",
			name: "Assign bugs to Coder",
			trigger: { kind: "issue.created" as const },
			conditions: [{ kind: "label" as const, has: "bug" }],
			actions: [{ kind: "assign" as const, memberId }],
		},
	};
}

describe("rules", () => {
	it("can pause a rule whose label was deleted and requires a valid label to resume", async () => {
		const { as, ok, rules } = await setup();
		await ok(owner, assignOnBug(coder.id));
		await ok(owner, { name: "label.delete", args: { id: "bug" } });

		const combined = await as(owner, {
			name: "rule.update",
			args: { id: "rule-1", patch: { enabled: false, name: "Edited" } },
		});
		expect(combined).toMatchObject({ ok: false, reason: "not_found" });

		await ok(owner, { name: "rule.update", args: { id: "rule-1", patch: { enabled: false } } });
		expect(await rules()).toEqual([expect.objectContaining({ id: "rule-1", enabled: false })]);

		const resumed = await as(owner, {
			name: "rule.update",
			args: { id: "rule-1", patch: { enabled: true } },
		});
		expect(resumed).toMatchObject({ ok: false, reason: "not_found" });

		await ok(owner, {
			name: "rule.update",
			args: { id: "rule-1", patch: { enabled: true, conditions: [] } },
		});
		expect(await rules()).toEqual([expect.objectContaining({ id: "rule-1", enabled: true })]);
	});

	it("can pause and repair a rule whose assignee was removed", async () => {
		const { workspace, as, ok, rules } = await setup();
		await ok(owner, assignOnBug(coder.id));
		await workspace.removeMember(coder.id);
		await ok(owner, { name: "rule.update", args: { id: "rule-1", patch: { enabled: false } } });
		const resumed = await as(owner, {
			name: "rule.update",
			args: { id: "rule-1", patch: { enabled: true } },
		});
		expect(resumed).toMatchObject({ ok: false, reason: "not_found" });
		const actions = [{ kind: "assign" as const, memberId: null }];
		await ok(owner, {
			name: "rule.update",
			args: { id: "rule-1", patch: { enabled: true, actions } },
		});
		expect(await rules()).toEqual([
			expect.objectContaining({ id: "rule-1", enabled: true, actions }),
		]);
	});

	it("are made, changed and removed by admins alone", async () => {
		const { as, ok, rules } = await setup();
		const created = assignOnBug(coder.id);
		expect(await as(alice, created)).toMatchObject({ ok: false, reason: "forbidden" });
		await ok(owner, created);
		expect(await rules()).toEqual([
			expect.objectContaining({ id: "rule-1", name: "Assign bugs to Coder", enabled: true }),
		]);
		expect(await as(alice, { name: "rule.delete", args: { id: "rule-1" } })).toMatchObject({
			ok: false,
			reason: "forbidden",
		});
		await ok(owner, {
			name: "rule.update",
			args: { id: "rule-1", patch: { enabled: false } },
		});
		expect((await rules())[0]).toMatchObject({ enabled: false });
		await ok(owner, { name: "rule.delete", args: { id: "rule-1" } });
		expect(await rules()).toEqual([]);
	});

	it("refuses references that do not exist", async () => {
		const { as, owner: _o } = { ...(await setup()), owner };
		const bad = assignOnBug("user-nobody");
		expect(await as(owner, bad)).toMatchObject({ ok: false, reason: "not_found" });
		const badLabel = {
			...assignOnBug(coder.id),
			args: { ...assignOnBug(coder.id).args, conditions: [{ kind: "label", has: "gone" }] },
		};
		expect(await as(owner, badLabel as MutationInput)).toMatchObject({
			ok: false,
			reason: "not_found",
		});
	});

	it("assigns a bug to the agent member when it is created, as the rule", async () => {
		const { ok, createIssue, issue, ruleLogs } = await setup();
		await ok(owner, assignOnBug(coder.id));
		await createIssue("i-1", { labelIds: ["bug"] });
		expect(await issue("i-1")).toMatchObject({ assigneeId: coder.id });
		expect(await ruleLogs()).toEqual([
			expect.objectContaining({ ruleId: "rule-1", kind: "fired", issueId: "i-1" }),
		]);
	});

	it("leaves an issue whose conditions do not hold alone, and logs the skip", async () => {
		const { ok, createIssue, issue, ruleLogs } = await setup();
		await ok(owner, assignOnBug(coder.id));
		await createIssue("i-1");
		expect(await issue("i-1")).toMatchObject({ assigneeId: null });
		expect(await ruleLogs()).toEqual([
			expect.objectContaining({ ruleId: "rule-1", kind: "skipped", detail: "conditions" }),
		]);
	});

	it("does nothing while disabled", async () => {
		const { ok, createIssue, issue } = await setup();
		await ok(owner, {
			...assignOnBug(coder.id),
			args: { ...assignOnBug(coder.id).args, enabled: false },
		});
		await createIssue("i-1", { labelIds: ["bug"] });
		expect(await issue("i-1")).toMatchObject({ assigneeId: null });
	});

	it("fires on an update only when a field it listens to changed", async () => {
		const { as, ok, createIssue, issue, ruleLogs } = await setup();
		await ok(owner, {
			name: "rule.create",
			args: {
				id: "rule-1",
				name: "Urgent means Coder",
				trigger: { kind: "issue.updated", fields: ["priority"] },
				conditions: [{ kind: "priority", is: 1 }],
				actions: [{ kind: "assign", memberId: coder.id }],
			},
		});
		await createIssue("i-1");
		const base = (await issue("i-1")).version;
		// A title change is not a priority change: no firing.
		await as(alice, {
			name: "issue.update",
			args: { id: "i-1", baseVersion: base, patch: { title: "Renamed" } },
		});
		expect(await ruleLogs()).toEqual([]);
		await as(alice, {
			name: "issue.update",
			args: { id: "i-1", baseVersion: base + 1, patch: { priority: 1 } },
		});
		expect(await issue("i-1")).toMatchObject({ assigneeId: coder.id, priority: 1 });
	});

	it.each([
		{ title: "Issue i-1", body: "ENG-1: Issue i-1 was filed by Alice" },
		{
			title: "Budget $$ for {{actor}}",
			body: "ENG-1: Budget $$ for {{actor}} was filed by Alice",
		},
	])("fills the comment template for a title of $title", async ({ title, body }) => {
		const { ok, createIssue, snapshot } = await setup();
		await ok(owner, {
			name: "rule.create",
			args: {
				id: "rule-1",
				name: "Welcome comment",
				trigger: { kind: "issue.created" },
				conditions: [],
				actions: [{ kind: "comment", body: "{{key}}: {{title}} was filed by {{actor}}" }],
			},
		});
		await createIssue("i-1", { title });
		const comments = (await snapshot()).comments.filter((row) => row.issueId === "i-1");
		expect(comments).toHaveLength(1);
		expect(comments[0]).toMatchObject({
			body,
			authorId: ruleActorId("rule-1"),
		});
	});

	it("triggers on a comment and chains no deeper than the depth cut", async () => {
		const { as, ok, createIssue, ruleLogs } = await setup();
		// A rule that comments on every comment would loop for ever without the depth cut.
		await ok(owner, {
			name: "rule.create",
			args: {
				id: "rule-1",
				name: "Echo",
				trigger: { kind: "comment.created" },
				conditions: [],
				actions: [{ kind: "comment", body: "echo" }],
			},
		});
		await createIssue("i-1");
		await as(alice, {
			name: "comment.create",
			args: { id: "c-1", issueId: "i-1", body: "first" },
		});
		const logs = await ruleLogs();
		const fired = logs.filter((row) => row.kind === "fired");
		const atDepth = logs.filter((row) => row.kind === "skipped" && row.detail === "depth");
		// The person's comment fires once, and each echo fires the next, until the cut.
		expect(fired.length).toBe(MAX_RULE_DEPTH);
		expect(atDepth.length).toBeGreaterThan(0);
	});

	it("writes the rule as the actor of what it does", async () => {
		const { ok, createIssue, snapshot } = await setup();
		await ok(owner, assignOnBug(coder.id));
		await createIssue("i-1", { labelIds: ["bug"] });
		const activities = (await snapshot()).activities.filter((row) => row.issueId === "i-1");
		const assignment = activities.find((row) => row.change.type === "assignee");
		expect(assignment).toMatchObject({ actorId: ruleActorId("rule-1") });
	});

	it("fails as a whole when an action does not fit the issue's team", async () => {
		const { ok, createIssue, issue, ruleLogs } = await setup();
		await ok(owner, {
			name: "rule.create",
			args: {
				id: "rule-1",
				name: "Impossible status",
				trigger: { kind: "issue.created" },
				conditions: [],
				actions: [
					{ kind: "assign", memberId: coder.id },
					{ kind: "setStatus", status: "no_such_status" },
				],
			},
		});
		await createIssue("i-1");
		// Nothing of the firing applies: the assignment is not made either.
		expect(await issue("i-1")).toMatchObject({ assigneeId: null });
		expect(await ruleLogs()).toEqual([
			expect.objectContaining({ kind: "failed", detail: "status" }),
		]);
		// The person's own write is unaffected.
		expect(await issue("i-1")).toMatchObject({ title: "Issue i-1" });
	});

	it("creates a linked issue from a template", async () => {
		const { ok, createIssue, snapshot } = await setup();
		await ok(owner, {
			name: "template.create",
			args: { id: "tpl", teamId: TEAM_ID, name: "Investigate", title: "Investigate: " },
		});
		await ok(owner, {
			name: "rule.create",
			args: {
				id: "rule-1",
				name: "Bugs need investigation",
				trigger: { kind: "issue.created" },
				conditions: [{ kind: "label", has: "bug" }],
				actions: [{ kind: "createLinkedIssue", templateId: "tpl", relation: "related" }],
			},
		});
		await createIssue("i-1", { labelIds: ["bug"] });
		const state = await snapshot();
		const linked = state.issues.find((row) => row.id !== "i-1");
		expect(linked).toBeDefined();
		expect(state.relations).toEqual([
			expect.objectContaining({ type: "related", issueId: "i-1", relatedIssueId: linked?.id }),
		]);
	});

	it("pauses itself past its firing limit, and a person switches it back on", async () => {
		const { ok, createIssue, rules, ruleLogs } = await setup();
		await ok(owner, {
			name: "rule.create",
			args: {
				id: "rule-1",
				name: "Noise",
				trigger: { kind: "issue.created" },
				conditions: [],
				actions: [{ kind: "setPriority", priority: 4 }],
			},
		});
		for (let i = 0; i < RULE_FIRES_PER_HOUR + 2; i++) await createIssue(`i-${i}`);
		const rule = (await rules())[0];
		expect(rule).toMatchObject({ enabled: false });
		expect((await ruleLogs()).some((row) => row.kind === "paused")).toBe(true);
		await ok(owner, { name: "rule.update", args: { id: "rule-1", patch: { enabled: true } } });
		expect((await rules())[0]).toMatchObject({ enabled: true });
	});

	it("caps a rule's log at its newest entries", async () => {
		const { ok, createIssue, ruleLogs } = await setup();
		await ok(owner, {
			name: "rule.create",
			args: {
				id: "rule-1",
				name: "Noise",
				trigger: { kind: "issue.created" },
				conditions: [{ kind: "text", contains: "nothing matches this" }],
				actions: [{ kind: "setPriority", priority: 4 }],
			},
		});
		for (let i = 0; i < 105; i++) await createIssue(`i-${i}`);
		const logs = (await ruleLogs()).filter((row) => row.ruleId === "rule-1");
		expect(logs.length).toBeLessThanOrEqual(100);
	});

	it("applies nothing of a firing a handler refuses midway", async () => {
		const { ok, createIssue, issue, ruleLogs } = await setup();
		// Twenty labels on the issue, so the firing's addLabel is refused by the handler, which
		// validateAction cannot foresee: the rollback must undo the priority the firing set first.
		for (let i = 0; i < MAX_LABELS_PER_ISSUE; i++) {
			await ok(owner, {
				name: "label.create",
				args: { id: `fill-${i}`, name: `Fill ${i}`, color: "#e5484d" },
			});
		}
		await ok(owner, {
			name: "label.create",
			args: { id: "extra", name: "Extra", color: "#e5484d" },
		});
		await ok(owner, {
			name: "rule.create",
			args: {
				id: "rule-1",
				name: "Half of me must not apply",
				trigger: { kind: "issue.created" },
				conditions: [],
				actions: [
					{ kind: "setPriority", priority: 1 },
					{ kind: "addLabel", labelId: "extra" },
				],
			},
		});
		await createIssue("i-1", {
			labelIds: Array.from({ length: MAX_LABELS_PER_ISSUE }, (_, i) => `fill-${i}`),
		});
		const row = await issue("i-1");
		expect(row).toMatchObject({ priority: 0 });
		expect(row.labelIds).not.toContain("extra");
		expect(await ruleLogs()).toEqual([
			expect.objectContaining({ kind: "failed", detail: "action" }),
		]);
		// The workspace keeps going: a later issue with room for the label fires whole.
		await createIssue("i-2");
		expect(await issue("i-2")).toMatchObject({ priority: 1, labelIds: ["extra"] });
	});

	it("writes what it does in the oplog as the rule, not as the person who set it off", async () => {
		const { workspace, ok, createIssue } = await setup();
		await ok(owner, assignOnBug(coder.id));
		// The owner created the label in setup. Its ID can also be the ID of an issue.
		await createIssue("bug", { labelIds: ["bug"] });
		expect(await oplogActors(workspace, "label", "bug")).toContain(owner.id);
		const actors = await oplogActors(workspace, "issue", "bug");
		expect(actors).not.toContain(owner.id);
		expect(actors).toContain(ruleActorId("rule-1"));
		// The person's own write is still theirs.
		expect(actors).toContain(alice.id);
	});

	it("deleting a rule deletes its log", async () => {
		const { ok, createIssue, ruleLogs } = await setup();
		await ok(owner, assignOnBug(coder.id));
		await createIssue("i-1", { labelIds: ["bug"] });
		expect((await ruleLogs()).length).toBeGreaterThan(0);
		await ok(owner, { name: "rule.delete", args: { id: "rule-1" } });
		expect(await ruleLogs()).toEqual([]);
	});
});

describe("rule previews", () => {
	const previewInput = {
		issueId: "i-1",
		trigger: { kind: "issue.created" as const },
		conditions: [{ kind: "label" as const, has: "bug" }],
		actions: [{ kind: "comment" as const, body: "{{key}}: {{title}} by {{actor}}" }],
		changedFields: [],
		actorId: alice.id,
	};

	it("evaluates a matching draft and renders its comment without writing", async () => {
		const { workspace, createIssue, snapshot } = await setup();
		await createIssue("i-1", { labelIds: ["bug"] });
		const before = await snapshot();

		const result = await workspace.rulePreview(owner, previewInput);

		expect(result).toMatchObject({
			ok: true,
			value: {
				issue: { id: "i-1", key: "ENG-1" },
				triggerMatches: true,
				actorRequired: true,
				fires: true,
				conditions: [{ index: 0, holds: true }],
				actions: [
					{
						index: 0,
						valid: true,
						detail: null,
						comment: "ENG-1: Issue i-1 by Alice",
					},
				],
			},
		});
		const after = await snapshot();
		expect(after.version).toBe(before.version);
		expect(after.issues).toEqual(before.issues);
		expect(after.comments).toEqual(before.comments);
		expect(after.ruleLogs).toEqual(before.ruleLogs);
		expect(after.activities).toEqual(before.activities);
	});

	it("reports a condition that fails on the current issue", async () => {
		const { workspace, createIssue } = await setup();
		await createIssue("i-1", { labelIds: ["bug"] });

		const result = await workspace.rulePreview(owner, {
			...previewInput,
			conditions: [{ kind: "priority", is: 1 }],
		});

		expect(result).toMatchObject({
			ok: true,
			value: {
				fires: false,
				conditions: [{ index: 0, holds: false }],
			},
		});
	});

	it("reports an invalid destination without firing", async () => {
		const { workspace, createIssue } = await setup();
		await createIssue("i-1");
		await workspace.removeMember(coder.id);

		const result = await workspace.rulePreview(owner, {
			...previewInput,
			conditions: [],
			actions: [{ kind: "assign", memberId: coder.id }],
			actorId: null,
		});

		expect(result).toMatchObject({
			ok: true,
			value: {
				fires: false,
				actions: [{ index: 0, valid: false, detail: "assignee" }],
			},
		});
	});

	it("uses the update fields the preview names", async () => {
		const { workspace, createIssue } = await setup();
		await createIssue("i-1");
		const input = {
			...previewInput,
			trigger: { kind: "issue.updated" as const, fields: ["priority" as const] },
			conditions: [],
			actions: [{ kind: "setPriority" as const, priority: 1 as const }],
			actorId: null,
		};

		expect(
			await workspace.rulePreview(owner, { ...input, changedFields: ["labels"] }),
		).toMatchObject({
			ok: true,
			value: { triggerMatches: false, fires: false },
		});
		expect(
			await workspace.rulePreview(owner, { ...input, changedFields: ["priority"] }),
		).toMatchObject({
			ok: true,
			value: { triggerMatches: true, fires: true },
		});
	});

	it("is for admins alone and asks who acted when the draft needs one", async () => {
		const { workspace, createIssue } = await setup();
		await createIssue("i-1");

		expect(await workspace.rulePreview(alice, previewInput)).toMatchObject({
			ok: false,
			reason: "forbidden",
		});
		expect(await workspace.rulePreview(owner, { ...previewInput, actorId: null })).toMatchObject({
			ok: false,
			reason: "invalid",
			message: "Choose who acted",
		});
	});
});
