import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
	MUTATION_ID_RETENTION_MS,
	type MutationArgs,
	type MutationInput,
} from "@gateweave/track-protocol";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { expect, it } from "vitest";
import migrations from "../drizzle/migrations";
import type { MemberProfile } from "../src";
import * as schema from "../src/db/schema";
import { freshWorkspace, type Workspace } from "./client";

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

async function setup() {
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
	const created = await ok(agent, "create-issue", {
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
			edit: { version, priority: { before: 3, after: 1 }, estimate: { before: null, after: 5 } },
		},
	]);
	expect(await update(agent, "edit", { priority: 1, estimate: 5 })).toEqual(result);
	expect(await stored(workspace, "edit")).toEqual(written);
});

it("keeps no journal for creation, human edits, no-ops, other fields or fully rejected edits", async () => {
	const { workspace, update } = await setup();
	expect(await update(owner, "human", { priority: 2 })).toMatchObject({ ok: true });
	expect(await update(agent, "noop", { estimate: null })).toMatchObject({ ok: true });
	expect(await update(agent, "title", { title: "New title" })).toMatchObject({ ok: true });
	expect(await update(agent, "conflict", { priority: 1 })).toMatchObject({
		ok: false,
		reason: "conflict",
	});
	expect(await stored(workspace, "conflict")).toMatchObject({
		issue: { priority: 2, estimate: null, title: "New title" },
		applied: undefined,
		journal: [],
	});
});

it("records only the estimate when the priority conflicts", async () => {
	const { workspace, update } = await setup();
	expect(await update(owner, "human", { priority: 2 })).toMatchObject({ ok: true });
	expect(await update(agent, "partial", { priority: 1, estimate: 5 })).toMatchObject({ ok: true });
	const written = await stored(workspace, "partial");
	expect(written.issue).toMatchObject({ priority: 2, estimate: 5 });
	expect(written.journal).toEqual([
		{
			mutationId: "partial",
			agentMemberId: agent.id,
			issueId: ISSUE_ID,
			edit: { version: written.issue?.version, estimate: { before: null, after: 5 } },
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
	const [proposal] = await workspace.proposals(ISSUE_ID);
	if (!proposal) throw new Error("Missing priority proposal");
	const written = await stored(workspace, "partial");
	expect(written.issue).toMatchObject({ priority: 3, estimate: 5 });
	expect(written.journal).toEqual([
		{
			mutationId: "partial",
			agentMemberId: agent.id,
			issueId: ISSUE_ID,
			edit: { version: written.issue?.version, estimate: { before: null, after: 5 } },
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
				priority: { before: 3, after: 1 },
				estimate: { before: null, after: 5 },
			},
		},
	]);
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
	expect(before.applied).toBeUndefined();
	expect(before.journal).toHaveLength(1);
	await runInDurableObject(workspace, (_, state) => {
		state.storage.sql.exec(`
			create trigger stop_agent_edit before insert on agent_issue_edits
			begin select raise(abort, 'test journal write failed'); end
		`);
	});
	// Catch inside the object so Workerd does not report the injected fault as an unhandled RPC rejection.
	await runInDurableObject(workspace, (instance) => {
		expect(() =>
			instance.mutate(agent, `client-${agent.id}`, "edit", {
				name: "issue.update",
				args: { id: ISSUE_ID, baseVersion, patch: { priority: 1, estimate: 5 } },
			}),
		).toThrow("test journal write failed");
	});
	expect(await stored(workspace, "edit")).toEqual(before);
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
