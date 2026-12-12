import { runInDurableObject } from "cloudflare:test";
import type { MutationInput } from "@gateweave/track-protocol";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";
import type { MemberProfile } from "../src";
import { readActiveApproval } from "../src/approvals";
import * as schema from "../src/db/schema";
import { freshWorkspace, TestClient, whole } from "./client";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const adminPerson: MemberProfile = {
	...owner,
	id: "user-admin",
	name: "Adam Admin",
	role: "admin",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const triage: MemberProfile = { ...owner, id: "user-triage", name: "Triage", role: "agent" };

const TEAM_ID = "team-eng";
const LANE = "worker";
const BINDING = "binding-1";

type Workspace = ReturnType<typeof freshWorkspace>;

async function approvalsDb<T>(
	workspace: Workspace,
	read: (db: ReturnType<typeof drizzle>) => T,
): Promise<T> {
	return runInDurableObject(workspace, (_instance, state) =>
		read(drizzle(state.storage, { schema }) as ReturnType<typeof drizzle>),
	);
}

async function lookup(workspace: Workspace, issueId: string, now: number) {
	return approvalsDb(workspace, (db) =>
		readActiveApproval(
			db as never as Parameters<typeof readActiveApproval>[0],
			issueId,
			LANE,
			BINDING,
			now,
		),
	);
}

async function approvalRows(workspace: Workspace, issueId: string) {
	return approvalsDb(workspace, (db) =>
		(db as ReturnType<typeof drizzle>)
			.select()
			.from(schema.issueApprovals)
			.where(eq(schema.issueApprovals.issueId, issueId))
			.all(),
	);
}

async function withIssue() {
	const workspace = freshWorkspace();
	const admin = await TestClient.live(workspace, owner);
	await workspace.syncMember(adminPerson);
	await workspace.syncMember(alice);
	await workspace.syncMember(triage);
	await admin.apply({
		name: "team.create",
		args: { id: TEAM_ID, key: "ENG", name: "Engineering" },
	});
	await admin.apply({
		name: "issue.create",
		args: { id: "issue-1", teamId: TEAM_ID, title: "Ship sync", sortOrder: "a0" },
	});
	const snapshot = await workspace.snapshot(owner);
	const issue = whole(snapshot.issues.find((row) => row.id === "issue-1"));
	return { workspace, admin, issue };
}

function approvalArgs(
	issue: { id: string; version: number },
	overrides: Record<string, unknown> = {},
) {
	return {
		id: crypto.randomUUID(),
		issueId: issue.id,
		issueVersion: issue.version,
		lane: LANE,
		bindingId: BINDING,
		expiresAt: Date.now() + 60_000,
		...overrides,
	};
}

function approve(
	issue: { id: string; version: number },
	overrides?: Record<string, unknown>,
): MutationInput {
	return { name: "issue.approve", args: approvalArgs(issue, overrides) } as MutationInput;
}

describe("issue approvals", () => {
	it("records an owner approval pinned to the exact revision, lane, binding and expiry", async () => {
		const { workspace, admin, issue } = await withIssue();
		const args = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args } as MutationInput);

		const rows = await approvalRows(workspace, issue.id);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: args.id,
			issueId: issue.id,
			issueVersion: issue.version,
			lane: LANE,
			bindingId: BINDING,
			approvedBy: owner.id,
			expiresAt: args.expiresAt,
			revokedAt: null,
			revokedBy: null,
		});
		const active = await lookup(workspace, issue.id, Date.now());
		expect(active?.id).toBe(args.id);
	});

	it("accepts an admin person's approval and refuses a plain member", async () => {
		const { workspace, admin, issue } = await withIssue();
		const asAdmin = await TestClient.live(workspace, adminPerson);
		await asAdmin.apply(approve(issue));
		expect(await lookup(workspace, issue.id, Date.now())).not.toBeNull();

		const asAlice = await TestClient.live(workspace, alice);
		const refused = await asAlice.mutate(approve(issue));
		expect(refused).toMatchObject({ type: "reject", reason: "forbidden" });
		expect((refused as { message?: string }).message).toMatch(/owners and admins/);
		void admin;
	});

	it("refuses an agent member as no person, whatever its authority elsewhere", async () => {
		const { workspace, issue } = await withIssue();
		const asAgent = await TestClient.live(workspace, triage);
		const refused = await asAgent.mutate(approve(issue));
		expect(refused).toMatchObject({ type: "reject", reason: "forbidden" });
		// The person check answers first: an agent reads as no person even before the role
		// question is asked, so the two guards are independent and in this order.
		expect((refused as { message?: string }).message).toMatch(/Only people/);

		const revoked = await asAgent.mutate({
			name: "issue.revokeApproval",
			args: { id: crypto.randomUUID() },
		} as MutationInput);
		expect(revoked).toMatchObject({ type: "reject", reason: "forbidden" });
		expect((revoked as { message?: string }).message).toMatch(/Only people/);
	});

	it("refuses an approval naming any revision but the current one", async () => {
		const { workspace, admin, issue } = await withIssue();
		const stale = await admin.mutate(approve(issue, { issueVersion: issue.version + 1 }));
		expect(stale).toMatchObject({ type: "reject", reason: "conflict" });
		expect(await approvalRows(workspace, issue.id)).toEqual([]);

		// After a real edit the pinned version moves, and yesterday's exact version is stale.
		await admin.apply({
			name: "issue.update",
			args: { id: issue.id, baseVersion: issue.version, patch: { priority: 2 } },
		});
		const outdated = await admin.mutate(approve(issue));
		expect(outdated).toMatchObject({ type: "reject", reason: "conflict" });
		expect(await approvalRows(workspace, issue.id)).toEqual([]);
	});

	it("fails closed the moment the issue moves past the approved revision", async () => {
		const { workspace, admin, issue } = await withIssue();
		await admin.apply(approve(issue));
		expect(await lookup(workspace, issue.id, Date.now())).not.toBeNull();

		await admin.apply({
			name: "issue.update",
			args: { id: issue.id, baseVersion: issue.version, patch: { priority: 3 } },
		});
		// The row survives as evidence; only the lookup's answer changes.
		expect(await approvalRows(workspace, issue.id)).toHaveLength(1);
		expect(await lookup(workspace, issue.id, Date.now())).toBeNull();
	});

	it("refuses an already-past expiry and reads an elapsed one as no approval", async () => {
		const { workspace, admin, issue } = await withIssue();
		const past = await admin.mutate(approve(issue, { expiresAt: Date.now() - 1 }));
		expect(past).toMatchObject({ type: "reject", reason: "invalid" });

		const args = approvalArgs(issue, { expiresAt: Date.now() + 30_000 });
		await admin.apply({ name: "issue.approve", args } as MutationInput);
		expect((await lookup(workspace, issue.id, Date.now()))?.id).toBe(args.id);
		expect(await lookup(workspace, issue.id, Date.now() + 31_000)).toBeNull();
		// An elapsed approval is evidence, not authority: the row stays exactly as written.
		expect((await approvalRows(workspace, issue.id))[0]?.revokedAt).toBeNull();
	});

	it("keeps the evidence of a revocation and refuses revoking twice or what is not there", async () => {
		const { workspace, admin, issue } = await withIssue();
		const args = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args } as MutationInput);

		const asAlice = await TestClient.live(workspace, alice);
		const stranger = await asAlice.mutate({
			name: "issue.revokeApproval",
			args: { id: args.id },
		} as MutationInput);
		expect(stranger).toMatchObject({ type: "reject", reason: "forbidden" });

		await admin.apply({ name: "issue.revokeApproval", args: { id: args.id } } as MutationInput);
		expect(await lookup(workspace, issue.id, Date.now())).toBeNull();
		const rows = await approvalRows(workspace, issue.id);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.revokedAt).not.toBeNull();
		expect(rows[0]?.revokedBy).toBe(owner.id);

		const again = await admin.mutate({
			name: "issue.revokeApproval",
			args: { id: args.id },
		} as MutationInput);
		expect(again).toMatchObject({ type: "reject", reason: "conflict" });
		const missing = await admin.mutate({
			name: "issue.revokeApproval",
			args: { id: crypto.randomUUID() },
		} as MutationInput);
		expect(missing).toMatchObject({ type: "reject", reason: "not_found" });
	});

	it("supersedes an active approval atomically, keeping the old row as evidence", async () => {
		const { workspace, admin, issue } = await withIssue();
		const first = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args: first } as MutationInput);
		const second = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args: second } as MutationInput);

		const rows = await approvalRows(workspace, issue.id);
		expect(rows).toHaveLength(2);
		const superseded = rows.find((row) => row.id === first.id);
		expect(superseded?.revokedAt).not.toBeNull();
		expect(superseded?.revokedBy).toBe(owner.id);
		expect((await lookup(workspace, issue.id, Date.now()))?.id).toBe(second.id);
	});

	it("answers nothing for an issue that is gone, and refuses approving a missing one", async () => {
		const { workspace, admin, issue } = await withIssue();
		const missing = await admin.mutate(approve({ id: "issue-missing", version: 1 }));
		expect(missing).toMatchObject({ type: "reject", reason: "not_found" });

		await admin.apply(approve(issue));
		await admin.apply({ name: "issue.delete", args: { id: issue.id } } as MutationInput);
		expect(await approvalRows(workspace, issue.id)).toHaveLength(1);
		expect(await lookup(workspace, issue.id, Date.now())).toBeNull();
	});

	it("does not replicate approvals to connected replicas", async () => {
		const { workspace, admin, issue } = await withIssue();
		await admin.apply(approve(issue));
		const snapshot = await workspace.snapshot(owner);
		expect(JSON.stringify(snapshot)).not.toContain(BINDING);
	});
});
