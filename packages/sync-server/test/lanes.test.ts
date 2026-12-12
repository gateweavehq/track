import { runInDurableObject } from "cloudflare:test";
import type { MutationInput } from "@gateweave/track-protocol";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";
import type { MemberProfile } from "../src";
import { readActiveApproval } from "../src/approvals";
import * as schema from "../src/db/schema";
import { LANE_RETIRED_BY_MEMBERSHIP, readActiveRegistration } from "../src/lanes";
import { freshWorkspace, TestClient, whole } from "./client";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const triage: MemberProfile = { ...owner, id: "user-triage", name: "Triage", role: "agent" };
const ops: MemberProfile = { ...owner, id: "user-ops", name: "Ops", role: "agent" };

const TEAM_ID = "team-eng";
const LANE = "worker";
const BINDING = "binding-1";
const GENERATION = "gen-lane-1";

type Workspace = ReturnType<typeof freshWorkspace>;

async function lanesDb<T>(
	workspace: Workspace,
	read: (db: ReturnType<typeof drizzle>) => T,
): Promise<T> {
	return runInDurableObject(workspace, (_instance, state) =>
		read(drizzle(state.storage, { schema }) as ReturnType<typeof drizzle>),
	);
}

async function registrationRows(workspace: Workspace) {
	return lanesDb(workspace, (db) =>
		(db as ReturnType<typeof drizzle>).select().from(schema.laneRegistrations).all(),
	);
}

async function activeRegistration(workspace: Workspace) {
	return lanesDb(workspace, (db) =>
		readActiveRegistration(
			db as never as Parameters<typeof readActiveRegistration>[0],
			LANE,
			BINDING,
		),
	);
}

async function approvalLookup(workspace: Workspace, issueId: string, now: number) {
	return lanesDb(workspace, (db) =>
		readActiveApproval(
			db as never as Parameters<typeof readActiveApproval>[0],
			issueId,
			LANE,
			BINDING,
			now,
		),
	);
}

function register(overrides: Record<string, unknown> = {}): MutationInput {
	return {
		name: "lane.register",
		args: {
			id: GENERATION,
			lane: LANE,
			bindingId: BINDING,
			agentMemberId: triage.id,
			...overrides,
		},
	} as MutationInput;
}

async function withWorkspace() {
	const workspace = freshWorkspace();
	const admin = await TestClient.live(workspace, owner);
	await workspace.syncMember(alice);
	await workspace.syncMember(triage);
	await workspace.syncMember(ops);
	await admin.apply({
		name: "team.create",
		args: { id: TEAM_ID, key: "ENG", name: "Engineering" },
	});
	return { workspace, admin };
}

async function withOwnedIssue() {
	const { workspace, admin } = await withWorkspace();
	await admin.apply(register());
	await admin.apply({
		name: "issue.create",
		args: { id: "issue-1", teamId: TEAM_ID, title: "Ship sync", sortOrder: "a0" },
	});
	const created = await workspace.snapshot(owner);
	const issue = whole(created.issues.find((row) => row.id === "issue-1"));
	await admin.apply({
		name: "issue.update",
		args: { id: issue.id, baseVersion: issue.version, patch: { assigneeId: triage.id } },
	});
	const snapshot = await workspace.snapshot(owner);
	return { workspace, admin, issue: whole(snapshot.issues.find((row) => row.id === "issue-1")) };
}

function approveIssueMutation(issue: { id: string; version: number }, generation: string) {
	return {
		name: "issue.approve",
		args: {
			id: crypto.randomUUID(),
			issueId: issue.id,
			issueVersion: issue.version,
			lane: LANE,
			bindingId: BINDING,
			registrationGeneration: generation,
			expiresAt: Date.now() + 60_000,
		},
	} as MutationInput;
}

describe("lane registrations", () => {
	it("records a registration with its audit and reads it back active", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(register());

		const rows = await registrationRows(workspace);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			generation: GENERATION,
			lane: LANE,
			bindingId: BINDING,
			agentMemberId: triage.id,
			registeredBy: owner.id,
			revokedAt: null,
			revokedBy: null,
		});
		expect((await activeRegistration(workspace))?.generation).toBe(GENERATION);
	});

	it("refuses a lane for anyone but an active agent member", async () => {
		const { workspace, admin } = await withWorkspace();

		const person = await admin.mutate(register({ agentMemberId: alice.id }));
		expect(person).toMatchObject({ type: "reject", reason: "invalid" });
		expect((person as { message?: string }).message).toMatch(/agent member/);

		const missing = await admin.mutate(register({ agentMemberId: "user-nobody" }));
		expect(missing).toMatchObject({ type: "reject", reason: "not_found" });
		expect(await registrationRows(workspace)).toEqual([]);
	});

	it("refuses a lane for a removed member", async () => {
		const { workspace, admin } = await withWorkspace();
		await lanesDb(workspace, (db) =>
			(db as ReturnType<typeof drizzle>).run(
				sql`update members set removed_at = 1 where user_id = ${triage.id}`,
			),
		);
		const refused = await admin.mutate(register());
		expect(refused).toMatchObject({ type: "reject", reason: "not_found" });
		expect(await registrationRows(workspace)).toEqual([]);
	});

	it("refuses member and agent actors, whatever their role", async () => {
		const { workspace } = await withWorkspace();
		const asAlice = await TestClient.live(workspace, alice);
		const refused = await asAlice.mutate(register());
		expect(refused).toMatchObject({ type: "reject", reason: "forbidden" });
		expect((refused as { message?: string }).message).toMatch(/owners and admins/);

		const asAgent = await TestClient.live(workspace, triage);
		const refusedAgent = await asAgent.mutate(register());
		expect(refusedAgent).toMatchObject({ type: "reject", reason: "forbidden" });
		// The person check answers first: an agent never holds lane authority, however
		// elevated its workspace role.
		expect((refusedAgent as { message?: string }).message).toMatch(/Only people/);
	});

	it("keeps one active registration per lane and per member", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(register());

		const sameLane = await admin.mutate(register({ id: "gen-other" }));
		expect(sameLane).toMatchObject({ type: "reject", reason: "conflict" });
		expect((sameLane as { message?: string }).message).toMatch(/lane already has an active/);

		const sameMember = await admin.mutate(
			register({ id: "gen-other", lane: "release", bindingId: "binding-9" }),
		);
		expect(sameMember).toMatchObject({ type: "reject", reason: "conflict" });
		expect((sameMember as { message?: string }).message).toMatch(/at most one/);

		// A lane repeats under no other binding, and a binding under no other lane: the
		// consumer pairs them one-to-one, so each is unique alone.
		const laneAgain = await admin.mutate(
			register({ id: "gen-lane-again", bindingId: "binding-other", agentMemberId: ops.id }),
		);
		expect(laneAgain).toMatchObject({ type: "reject", reason: "conflict" });
		expect((laneAgain as { message?: string }).message).toMatch(/lane already has an active/);

		const bindingAgain = await admin.mutate(
			register({ id: "gen-binding-again", lane: "release", agentMemberId: ops.id }),
		);
		expect(bindingAgain).toMatchObject({ type: "reject", reason: "conflict" });
		expect((bindingAgain as { message?: string }).message).toMatch(/binding already has an active/);

		// A second member fronts a second lane without conflict.
		await admin.apply(
			register({
				id: "gen-second",
				lane: "release",
				bindingId: "binding-9",
				agentMemberId: ops.id,
			}),
		);
		expect(await registrationRows(workspace)).toHaveLength(2);
	});

	it("revokes with audit, refuses a second revoke, and frees both slots", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(register());
		await admin.apply({ name: "lane.revoke", args: { id: GENERATION } } as MutationInput);

		const rows = await registrationRows(workspace);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.revokedAt).not.toBeNull();
		expect(rows[0]?.revokedBy).toBe(owner.id);
		expect(await activeRegistration(workspace)).toBeNull();

		const again = await admin.mutate({
			name: "lane.revoke",
			args: { id: GENERATION },
		} as MutationInput);
		expect(again).toMatchObject({ type: "reject", reason: "conflict" });
		const missing = await admin.mutate({
			name: "lane.revoke",
			args: { id: "gen-nothing" },
		} as MutationInput);
		expect(missing).toMatchObject({ type: "reject", reason: "not_found" });

		// Revocation frees the lane, the binding and the member: a retarget of the very same
		// pair is a new generation, never a revival.
		await admin.apply(register({ id: "gen-retarget" }));
		const retargeted = await registrationRows(workspace);
		expect(retargeted).toHaveLength(2);
		expect((await activeRegistration(workspace))?.generation).toBe("gen-retarget");
	});

	it("refuses lane and binding shapes the consumer can never admit", async () => {
		const { workspace, admin } = await withWorkspace();
		for (const bad of [
			{ lane: "Worker" },
			{ lane: "1worker" },
			{ lane: `w${"o".repeat(64)}` },
			{ bindingId: "Binding-1" },
			{ bindingId: `b${"i".repeat(32)}` },
		]) {
			const refused = await admin.mutate(register(bad));
			expect(refused).toMatchObject({ type: "reject", reason: "invalid" });
		}
		expect(await registrationRows(workspace)).toEqual([]);
	});

	it("refuses a reused generation id before any other check", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(register());
		const reused = await admin.mutate(register({ agentMemberId: ops.id }));
		expect(reused).toMatchObject({ type: "reject", reason: "conflict" });
		expect((reused as { message?: string }).message).toMatch(/already exists/);
		expect(await registrationRows(workspace)).toHaveLength(1);
	});
});

describe("ownership-pinned approvals", () => {
	it("refuses an approval pinning a dead or foreign generation", async () => {
		const { workspace, admin, issue } = await withOwnedIssue();

		const dead = await admin.mutate(approveIssueMutation(issue, "gen-nothing"));
		expect(dead).toMatchObject({ type: "reject", reason: "invalid" });
		expect((dead as { message?: string }).message).toMatch(/live lane registration/);

		// A live generation of another lane is a caller bug, not ownership.
		await admin.apply(
			register({ id: "gen-elsewhere", lane: "release", bindingId: "b-2", agentMemberId: ops.id }),
		);
		const foreign = await admin.mutate(approveIssueMutation(issue, "gen-elsewhere"));
		expect(foreign).toMatchObject({ type: "reject", reason: "invalid" });
		expect((foreign as { message?: string }).message).toMatch(/different lane or binding/);

		const rows = await lanesDb(workspace, (db) =>
			(db as ReturnType<typeof drizzle>).select().from(schema.issueApprovals).all(),
		);
		expect(rows).toEqual([]);
	});

	it("reads the approval alive through a live generation and a live assignment", async () => {
		const { workspace, admin, issue } = await withOwnedIssue();
		await admin.apply(approveIssueMutation(issue, GENERATION));
		const active = await approvalLookup(workspace, issue.id, Date.now());
		expect(active).not.toBeNull();
		expect(active?.registrationGeneration).toBe(GENERATION);
	});

	it("reads a generationless approval as no approval at all", async () => {
		const { workspace, admin, issue } = await withOwnedIssue();
		await admin.apply(approveIssueMutation(issue, GENERATION));
		// Rows written before lanes existed carry no pin: erase it as the migration would
		// have left it, and the lookup must fail closed rather than grandfather the row.
		await lanesDb(workspace, (db) =>
			(db as ReturnType<typeof drizzle>).run(
				sql`update issue_approvals set registration_generation = null`,
			),
		);
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();
	});

	it("reads a revoked generation as no approval, and the retarget cannot revive it", async () => {
		const { workspace, admin, issue } = await withOwnedIssue();
		await admin.apply(approveIssueMutation(issue, GENERATION));
		expect(await approvalLookup(workspace, issue.id, Date.now())).not.toBeNull();

		await admin.apply({ name: "lane.revoke", args: { id: GENERATION } } as MutationInput);
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();

		// The retarget re-registers the same lane, binding and member under a new generation.
		// The approval pinned to the dead generation stays dead: ownership does not drift.
		await admin.apply(register({ id: "gen-retarget" }));
		expect(await activeRegistration(workspace)).not.toBeNull();
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();
	});

	it("reads a member's role loss or removal as no approval", async () => {
		const { workspace, admin, issue } = await withOwnedIssue();
		await admin.apply(approveIssueMutation(issue, GENERATION));

		await lanesDb(workspace, (db) =>
			(db as ReturnType<typeof drizzle>).run(
				sql`update members set role = 'member' where user_id = ${triage.id}`,
			),
		);
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();
		expect(await activeRegistration(workspace)).toBeNull();

		await lanesDb(workspace, (db) =>
			(db as ReturnType<typeof drizzle>).run(
				sql`update members set role = 'agent', removed_at = 1 where user_id = ${triage.id}`,
			),
		);
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();
	});

	it("reads reassignment away from the lane's member as no approval", async () => {
		const { workspace, admin, issue } = await withOwnedIssue();
		await admin.apply(approveIssueMutation(issue, GENERATION));
		expect(await approvalLookup(workspace, issue.id, Date.now())).not.toBeNull();

		const current = whole(
			(await workspace.snapshot(owner)).issues.find((row) => row.id === issue.id),
		);
		await admin.apply({
			name: "issue.update",
			args: { id: issue.id, baseVersion: current.version, patch: { assigneeId: ops.id } },
		});
		// The row survives as evidence; the reassignment — and the version bump it causes —
		// both read dead.
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();
	});

	it("serves each lane only its own ownership: a synthetic cross-lane case", async () => {
		const { workspace, admin } = await withWorkspace();
		// Two lanes, two members. Lane A's issue is assigned to lane A's member; an approval
		// pinned to lane A's generation answers only lane A's triple.
		await admin.apply(register());
		await admin.apply(
			register({ id: "gen-b", lane: "release", bindingId: "binding-2", agentMemberId: ops.id }),
		);
		await admin.apply({
			name: "issue.create",
			args: { id: "issue-x", teamId: TEAM_ID, title: "Cross lane", sortOrder: "a1" },
		});
		const created = whole(
			(await workspace.snapshot(owner)).issues.find((row) => row.id === "issue-x"),
		);
		await admin.apply({
			name: "issue.update",
			args: { id: created.id, baseVersion: created.version, patch: { assigneeId: triage.id } },
		});
		const issue = whole(
			(await workspace.snapshot(owner)).issues.find((row) => row.id === "issue-x"),
		);
		await admin.apply(approveIssueMutation(issue, GENERATION));

		expect(await approvalLookup(workspace, issue.id, Date.now())).not.toBeNull();
		// Lane B's triple never reads lane A's approval, whatever it pins.
		const asLaneB = await lanesDb(workspace, (db) =>
			readActiveApproval(
				db as never as Parameters<typeof readActiveApproval>[0],
				issue.id,
				"release",
				"binding-2",
				Date.now(),
			),
		);
		expect(asLaneB).toBeNull();
	});
});

describe("membership writes retire lane generations", () => {
	async function approved() {
		const fixture = await withOwnedIssue();
		await fixture.admin.apply(approveIssueMutation(fixture.issue, GENERATION));
		expect(await approvalLookup(fixture.workspace, fixture.issue.id, Date.now())).not.toBeNull();
		return fixture;
	}

	it("removal retires the generation in the same write, and re-adding cannot revive it", async () => {
		const { workspace, admin, issue } = await approved();

		await workspace.removeMember(triage.id);
		// The registration died with the membership: revoked, and the audit names the
		// membership write — never a person — as the revoker.
		const rows = await registrationRows(workspace);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.revokedAt).not.toBeNull();
		expect(rows[0]?.revokedBy).toBe(LANE_RETIRED_BY_MEMBERSHIP);
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();

		// The member returns with the same user id, an agent once more. The generation stays
		// dead: revival is exactly what the retirement exists to prevent.
		await workspace.syncMember(triage);
		expect(await activeRegistration(workspace)).toBeNull();
		const stillDead = await registrationRows(workspace);
		expect(stillDead[0]?.revokedBy).toBe(LANE_RETIRED_BY_MEMBERSHIP);
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();

		// What revives the lane is a new registration and a new approval, never the old rows.
		await admin.apply(register({ id: "gen-after-return" }));
		const current = whole(
			(await workspace.snapshot(owner)).issues.find((row) => row.id === issue.id),
		);
		await admin.apply(approveIssueMutation(current, "gen-after-return"));
		expect(await approvalLookup(workspace, issue.id, Date.now())).not.toBeNull();
	});

	it("role loss retires the generation, and regaining the role cannot revive it", async () => {
		const { workspace, issue } = await approved();

		await workspace.syncMember({ ...triage, role: "member" });
		const rows = await registrationRows(workspace);
		expect(rows[0]?.revokedAt).not.toBeNull();
		expect(rows[0]?.revokedBy).toBe(LANE_RETIRED_BY_MEMBERSHIP);
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();

		await workspace.syncMember(triage);
		expect(await activeRegistration(workspace)).toBeNull();
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();
	});

	it("forgetting retires the registry slot, though the tombstone can never return", async () => {
		const { workspace, issue } = await approved();

		await workspace.forgetPerson(triage.id);
		const rows = await registrationRows(workspace);
		expect(rows[0]?.revokedAt).not.toBeNull();
		expect(rows[0]?.revokedBy).toBe(LANE_RETIRED_BY_MEMBERSHIP);
		expect(await approvalLookup(workspace, issue.id, Date.now())).toBeNull();

		// The tombstone refuses resurrection — state.ts's forgotten guard — so even a sync of
		// the same user id writes nothing, and the generation is dead either way.
		await workspace.syncMember(triage);
		const members = await lanesDb(workspace, (db) =>
			(db as ReturnType<typeof drizzle>).select().from(schema.members).all(),
		);
		const row = members.find((member) => member.userId === triage.id);
		expect(row?.email).toBe("");
		expect(await activeRegistration(workspace)).toBeNull();
	});

	it("a human lane.revoke never reads as a membership retirement", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(register());
		await admin.apply({ name: "lane.revoke", args: { id: GENERATION } } as MutationInput);
		const rows = await registrationRows(workspace);
		expect(rows[0]?.revokedBy).toBe(owner.id);
	});
});

describe("admission predicate at write time", () => {
	it("refuses approval while the lane's member does not hold the issue, before superseding", async () => {
		const { workspace, admin, issue } = await withOwnedIssue();
		await admin.apply(approveIssueMutation(issue, GENERATION));
		const [grant] = await lanesDb(workspace, (db) =>
			(db as ReturnType<typeof drizzle>).select().from(schema.issueApprovals).all(),
		);

		// The issue moves to another member. An approval naming the new, correct revision is
		// still invalid — the lane's member no longer holds it — and, above all, the good
		// grant's row is not consumed: it stays exactly as written, unrevoked.
		const current = whole(
			(await workspace.snapshot(owner)).issues.find((row) => row.id === issue.id),
		);
		await admin.apply({
			name: "issue.update",
			args: { id: issue.id, baseVersion: current.version, patch: { assigneeId: ops.id } },
		});
		const moved = whole(
			(await workspace.snapshot(owner)).issues.find((row) => row.id === issue.id),
		);
		const refused = await admin.mutate(approveIssueMutation(moved, GENERATION));
		expect(refused).toMatchObject({ type: "reject", reason: "invalid" });
		expect((refused as { message?: string }).message).toMatch(/does not hold this issue/);

		const rows = await lanesDb(workspace, (db) =>
			(db as ReturnType<typeof drizzle>)
				.select()
				.from(schema.issueApprovals)
				.where(eq(schema.issueApprovals.issueId, issue.id))
				.all(),
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).toBe(grant?.id);
		expect(rows[0]?.revokedAt).toBeNull();
	});

	it("refuses approval while the member is re-roled, rather than write a dead-on-arrival row", async () => {
		const { workspace, admin, issue } = await withOwnedIssue();
		await workspace.syncMember({ ...triage, role: "member" });
		// The re-role retired the generation in the same write, so the pin is dead before the
		// approval is even written — the refusal names the dead registration.
		const refused = await admin.mutate(approveIssueMutation(issue, GENERATION));
		expect(refused).toMatchObject({ type: "reject", reason: "invalid" });
		const rows = await lanesDb(workspace, (db) =>
			(db as ReturnType<typeof drizzle>).select().from(schema.issueApprovals).all(),
		);
		expect(rows).toEqual([]);
	});
});
