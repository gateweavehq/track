import { runInDurableObject } from "cloudflare:test";
import { MAX_APPROVAL_TTL_MS, type MutationInput } from "@gateweave/track-protocol";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { decodeJwt, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import type { MemberProfile } from "../src";
import {
	issueTrackApprovalReceipt,
	redeemTrackApprovalReceipt,
	trackApprovalActionHash,
} from "../src/approval-receipt";
import { approveIssue, consumeApproval, readActiveApproval } from "../src/approvals";
import * as schema from "../src/db/schema";
import type { Db } from "../src/state";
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

async function approvalsDb<T>(workspace: Workspace, read: (db: Db) => T): Promise<T> {
	return runInDurableObject(workspace, (_instance, state) =>
		read(drizzle(state.storage, { schema })),
	);
}

async function lookup(
	workspace: Workspace,
	issueId: string,
	now: number,
	lane = LANE,
	binding = BINDING,
) {
	return approvalsDb(workspace, (db) => readActiveApproval(db, issueId, lane, binding, now));
}

type ApprovalTarget = Parameters<typeof consumeApproval>[1];

async function consume(workspace: Workspace, target: ApprovalTarget, runId: string, now: number) {
	return approvalsDb(workspace, (db) => consumeApproval(db, target, runId, now));
}

async function expectUnconsumable(workspace: Workspace, target: ApprovalTarget, now: number) {
	expect(await consume(workspace, target, "run-late", now)).toBeNull();
	expect(await approvalRows(workspace, target.issueId)).toEqual([
		expect.objectContaining({ consumedAt: null, consumedBy: null }),
	]);
}

async function approvalRows(workspace: Workspace, issueId: string) {
	return approvalsDb(workspace, (db) =>
		db.select().from(schema.issueApprovals).where(eq(schema.issueApprovals.issueId, issueId)).all(),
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
	it("accepts exactly seven days and refuses one millisecond longer", async () => {
		const { workspace, issue } = await withIssue();
		const now = Date.now();
		const expiresAt = now + MAX_APPROVAL_TTL_MS;
		const accepted = approvalArgs(issue, { expiresAt });
		await approvalsDb(workspace, (db) => {
			const member = db
				.select()
				.from(schema.members)
				.where(eq(schema.members.userId, owner.id))
				.get();
			if (!member) throw new Error("Missing workspace owner");
			const actor = { member, clientId: "browser" };
			approveIssue(db, now, actor, accepted);
			expect(() =>
				approveIssue(db, now, actor, approvalArgs(issue, { expiresAt: expiresAt + 1 })),
			).toThrowError(expect.objectContaining({ reason: "invalid" }));
		});
		expect((await lookup(workspace, issue.id, now))?.id).toBe(accepted.id);
	});

	it("keeps approvals scoped to the issue, lane and binding", async () => {
		const { workspace, admin, issue } = await withIssue();
		await admin.apply({
			name: "issue.create",
			args: { id: "issue-2", teamId: TEAM_ID, title: "Other issue", sortOrder: "a1" },
		});
		const first = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args: first });
		const now = Date.now();
		expect(await lookup(workspace, issue.id, now, LANE, "binding-2")).toBeNull();
		expect(await lookup(workspace, issue.id, now, "other-lane")).toBeNull();
		expect(await lookup(workspace, "issue-2", now)).toBeNull();
		const second = approvalArgs(issue, { bindingId: "binding-2" });
		await admin.apply({ name: "issue.approve", args: second });
		expect((await lookup(workspace, issue.id, now))?.id).toBe(first.id);
		expect((await lookup(workspace, issue.id, now, LANE, "binding-2"))?.id).toBe(second.id);
		expect(
			await consume(workspace, { ...first, bindingId: second.bindingId }, "wrong-binding", now),
		).toBeNull();
		expect(
			await consume(workspace, { ...first, issueId: "issue-2" }, "wrong-issue", now),
		).toBeNull();
		expect(
			await consume(workspace, { ...first, lane: "other-lane" }, "wrong-lane", now),
		).toBeNull();
	});

	it("consumes an approval once and preserves the first run as evidence", async () => {
		const { workspace, admin, issue } = await withIssue();
		const args = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args });
		const now = Date.now();
		const evidence = { id: args.id, consumedAt: now, consumedBy: "run-1" };
		expect(await consume(workspace, args, "run-1", now)).toMatchObject(evidence);
		expect(await consume(workspace, args, "run-2", now + 1)).toBeNull();
		expect(await lookup(workspace, issue.id, now)).toBeNull();
		await admin.apply(approve(issue));
		expect(await approvalRows(workspace, issue.id)).toContainEqual(
			expect.objectContaining({ ...evidence, revokedBy: owner.id }),
		);
	});

	it("refuses MCP approval and revocation for the same owner who succeeds in the browser", async () => {
		const { workspace, admin, issue } = await withIssue();
		const mcp = await TestClient.live(workspace, owner, "mcp:test");
		const grant = approve(issue);
		expect(await mcp.mutate(grant)).toMatchObject({ type: "reject", reason: "forbidden" });
		await admin.apply(grant);
		const row = await lookup(workspace, issue.id, Date.now());
		if (!row) throw new Error("Missing browser approval");
		const revoke = { name: "issue.revokeApproval", args: { id: row.id } } as const;
		expect(await mcp.mutate(revoke)).toMatchObject({ type: "reject", reason: "forbidden" });
		await admin.apply(revoke);
		expect(await lookup(workspace, issue.id, Date.now())).toBeNull();
	});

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
		const args = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args });
		expect(await lookup(workspace, issue.id, Date.now())).not.toBeNull();

		await admin.apply({
			name: "issue.update",
			args: { id: issue.id, baseVersion: issue.version, patch: { priority: 3 } },
		});
		// The row survives as evidence; only the lookup's answer changes.
		expect(await approvalRows(workspace, issue.id)).toHaveLength(1);
		expect(await lookup(workspace, issue.id, Date.now())).toBeNull();
		await expectUnconsumable(workspace, args, Date.now());
	});

	it("refuses an already-past expiry and reads an elapsed one as no approval", async () => {
		const { workspace, admin, issue } = await withIssue();
		const past = await admin.mutate(approve(issue, { expiresAt: Date.now() - 1 }));
		expect(past).toMatchObject({ type: "reject", reason: "invalid" });

		const args = approvalArgs(issue, { expiresAt: Date.now() + 30_000 });
		await admin.apply({ name: "issue.approve", args } as MutationInput);
		expect((await lookup(workspace, issue.id, Date.now()))?.id).toBe(args.id);
		expect(await lookup(workspace, issue.id, Date.now() + 31_000)).toBeNull();
		await expectUnconsumable(workspace, args, args.expiresAt);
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
		await expectUnconsumable(workspace, args, Date.now());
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
		const now = Date.now();
		expect(await consume(workspace, first, "superseded-run", now)).toBeNull();
		expect((await lookup(workspace, issue.id, now))?.id).toBe(second.id);
		expect(await consume(workspace, second, "replacement-run", now)).toMatchObject({
			id: second.id,
			consumedBy: "replacement-run",
			consumedAt: now,
		});
	});

	it("answers nothing for an issue that is gone, and refuses approving a missing one", async () => {
		const { workspace, admin, issue } = await withIssue();
		const missing = await admin.mutate(approve({ id: "issue-missing", version: 1 }));
		expect(missing).toMatchObject({ type: "reject", reason: "not_found" });

		const args = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args });
		await admin.apply({ name: "issue.delete", args: { id: issue.id } } as MutationInput);
		expect(await approvalRows(workspace, issue.id)).toHaveLength(1);
		expect(await lookup(workspace, issue.id, Date.now())).toBeNull();
		await expectUnconsumable(workspace, args, Date.now());
	});

	it("does not replicate approvals to connected replicas", async () => {
		const { workspace, admin, issue } = await withIssue();
		await admin.apply(approve(issue));
		const snapshot = await workspace.snapshot(owner);
		expect(JSON.stringify(snapshot)).not.toContain(BINDING);
	});

	it("rejects approving an intake request or an archived issue", async () => {
		const { workspace, admin, issue } = await withIssue();
		await admin.apply({
			name: "issue.create",
			args: {
				id: "issue-intake",
				teamId: TEAM_ID,
				title: "A request",
				sortOrder: "a1",
				intake: true,
			},
		} as MutationInput);
		// A deliberately wrong pin: eligibility must refuse before the version is compared,
		// so even this reads invalid rather than conflict.
		const intakeRefused = await admin.mutate(approve({ id: "issue-intake", version: 0 }));
		expect(intakeRefused).toMatchObject({ type: "reject", reason: "invalid" });

		const snap = await workspace.snapshot(owner);
		const intakeRow = snap.issues.find((row) => row.id === "issue-intake");
		const exactIntake = await admin.mutate(
			approve({
				id: "issue-intake",
				version: intakeRow && "version" in intakeRow ? (intakeRow.version as number) : 0,
			}),
		);
		expect(exactIntake).toMatchObject({ type: "reject", reason: "invalid" });

		await admin.apply({
			name: "issue.update",
			args: { id: issue.id, baseVersion: issue.version, patch: { status: "done" } },
		});
		const afterDone = await workspace.snapshot(owner);
		const doneRow = whole(afterDone.issues.find((row) => row.id === issue.id));
		await admin.apply({
			name: "issue.archive",
			args: { id: issue.id, archived: true },
		} as MutationInput);
		const exactArchived = await admin.mutate(
			approve({ id: issue.id, version: doneRow.version + 1 }),
		);
		expect(exactArchived).toMatchObject({ type: "reject", reason: "invalid" });
		expect(await approvalRows(workspace, issue.id)).toEqual([]);
	});

	it("denies specifically because of archivedAt, the version pin untouched", async () => {
		const { workspace, admin, issue } = await withIssue();
		const args = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args });
		expect(await lookup(workspace, issue.id, Date.now())).not.toBeNull();

		// Only the flag moves: the issue keeps the exact version the approval names, so the
		// denial cannot be the version comparison's doing.
		await approvalsDb(workspace, (db) => {
			db.run(sql`update issues set archived_at = ${Date.now()} where id = 'issue-1'`);
		});
		const rows = await approvalsDb(workspace, (db) =>
			db
				.select({ version: schema.issues.version })
				.from(schema.issues)
				.where(eq(schema.issues.id, "issue-1"))
				.all(),
		);
		expect(rows[0]?.version).toBe(issue.version);
		expect(await lookup(workspace, issue.id, Date.now())).toBeNull();
		await expectUnconsumable(workspace, args, Date.now());
	});

	it("denies specifically because of intake, the version pin untouched", async () => {
		const { workspace, admin, issue } = await withIssue();
		const args = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args });
		expect(await lookup(workspace, issue.id, Date.now())).not.toBeNull();

		await approvalsDb(workspace, (db) => {
			db.run(sql`update issues set intake = 1 where id = 'issue-1'`);
		});
		const rows = await approvalsDb(workspace, (db) =>
			db
				.select({ version: schema.issues.version })
				.from(schema.issues)
				.where(eq(schema.issues.id, "issue-1"))
				.all(),
		);
		expect(rows[0]?.version).toBe(issue.version);
		expect(await lookup(workspace, issue.id, Date.now())).toBeNull();
		await expectUnconsumable(workspace, args, Date.now());
	});

	it("answers a duplicate approval id with a typed conflict, keeping every row's evidence", async () => {
		const { workspace, admin, issue } = await withIssue();
		const first = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args: first } as MutationInput, "mutation-one");

		// A distinct mutation id carries the same approval id: idempotency does not apply,
		// and the answer must be the typed conflict rather than a storage error.
		const reused = await admin.mutate(
			{ name: "issue.approve", args: first } as MutationInput,
			"mutation-two",
		);
		expect(reused).toMatchObject({ type: "reject", reason: "conflict" });
		let rows = await approvalRows(workspace, issue.id);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.revokedAt).toBeNull();
		expect((await lookup(workspace, issue.id, Date.now()))?.id).toBe(first.id);

		// Supersede with a fresh approval id, then reuse the first id again: the precheck
		// must fire before any supersession, so both rows survive exactly as they were.
		const second = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args: second } as MutationInput, "mutation-three");
		const reusedAgain = await admin.mutate(
			{ name: "issue.approve", args: first } as MutationInput,
			"mutation-four",
		);
		expect(reusedAgain).toMatchObject({ type: "reject", reason: "conflict" });
		rows = await approvalRows(workspace, issue.id);
		expect(rows).toHaveLength(2);
		const retired = rows.find((row) => row.id === first.id);
		expect(retired?.revokedAt).not.toBeNull();
		expect((await lookup(workspace, issue.id, Date.now()))?.id).toBe(second.id);
	});
});

describe("shared approval receipt issuance", () => {
	it("matches the v1 Track action digest and binds the exact revision", async () => {
		const expected = "8399c1b7e366242c24d6448a9c1ad371fcd8aa7b59af29dd2a122f89cfbe176e";
		const action = { bindingId: "binding-1", issueId: "issue-1", issueVersion: 7, lane: "review" };
		expect(await trackApprovalActionHash("workspace-1", action)).toBe(expected);
		expect(await trackApprovalActionHash("workspace-1", { ...action, issueVersion: 8 })).not.toBe(
			expected,
		);
	});

	it("reserves and signs once for the exact decision and caps expiry to its lifetime", async () => {
		const { workspace, admin, issue } = await withIssue();
		const now = Date.now();
		const args = approvalArgs(issue, { expiresAt: now + 30_321 });
		await admin.apply({ name: "issue.approve", args });
		const { privateKey, publicKey } = await generateKeyPair("Ed25519");
		const signer = {
			issuer: "https://track.example.test",
			audience: "dispatch",
			keyId: "test-key",
			key: privateKey,
		};
		const tokens = await approvalsDb(workspace, (db) =>
			Promise.all([
				issueTrackApprovalReceipt(db, "workspace-1", args, signer, () => now),
				issueTrackApprovalReceipt(db, "workspace-1", args, signer, () => now),
			]),
		);
		const [token] = tokens.filter((value) => value !== null);
		expect(tokens.filter((value) => value !== null)).toHaveLength(1);
		if (!token) throw new Error("Missing signed approval receipt");
		const { payload, protectedHeader } = await jwtVerify(token, publicKey, {
			issuer: signer.issuer,
			audience: signer.audience,
			algorithms: ["Ed25519"],
			typ: "gateweave-approval-v1+jwt",
			currentDate: new Date(now),
		});
		const digest = await trackApprovalActionHash("workspace-1", args);
		expect(payload).toMatchObject({
			act: digest,
			method: "track",
			iat: Math.floor(now / 1000),
			exp: Math.floor(args.expiresAt / 1000),
		});
		expect(payload.sub).toMatch(/^[a-f0-9]{64}$/);
		expect(payload.sub).not.toContain(owner.id);
		expect(protectedHeader.kid).toBe(signer.keyId);
		expect(await approvalRows(workspace, issue.id)).toEqual([
			expect.objectContaining({
				id: args.id,
				receiptId: payload.jti,
				receiptActionHash: digest,
				receiptIssuer: signer.issuer,
				receiptAudience: signer.audience,
			}),
		]);
	});

	it("rechecks the same approval after deriving the signing claims", async () => {
		const { workspace, admin, issue } = await withIssue();
		const now = Date.now();
		const args = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args });
		const { privateKey } = await generateKeyPair("Ed25519");
		const signer = {
			issuer: "https://track.example.test",
			audience: "dispatch",
			keyId: "test-key",
			key: privateKey,
		};
		let checks = 0;
		const token = await approvalsDb(workspace, (db) =>
			issueTrackApprovalReceipt(db, "workspace-1", args, signer, () => {
				if (++checks === 2) {
					db.update(schema.issueApprovals)
						.set({ revokedAt: now })
						.where(eq(schema.issueApprovals.id, args.id))
						.run();
				}
				return now;
			}),
		);
		expect(checks).toBe(2);
		expect(token).toBeNull();
		expect(await approvalRows(workspace, issue.id)).toEqual([
			expect.objectContaining({ id: args.id, receiptId: null }),
		]);
	});
});

async function withSignedReceipt() {
	const { workspace, admin, issue } = await withIssue();
	const now = Date.now();
	const target = approvalArgs(issue);
	await admin.apply({ name: "issue.approve", args: target });
	const { privateKey, publicKey } = await generateKeyPair("Ed25519");
	const signer = {
		issuer: "https://track.example.test",
		audience: "dispatch",
		keyId: "test-key",
		key: privateKey,
	};
	const verifier = {
		issuer: signer.issuer,
		audience: signer.audience,
		keys: new Map([[signer.keyId, publicKey]]),
	};
	const workspaceId = "workspace-1";
	const token = await approvalsDb(workspace, (db) =>
		issueTrackApprovalReceipt(db, workspaceId, target, signer, () => now),
	);
	if (!token) throw new Error("Missing signed approval receipt");
	return {
		workspace,
		admin,
		issue,
		target,
		workspaceId,
		now,
		token,
		verifier,
		privateKey,
		keyId: signer.keyId,
	};
}

describe("shared approval receipt redemption", () => {
	it("matches the authenticated dispatch scope and consumes the exact signed receipt once", async () => {
		const { workspace, target, workspaceId, now, token, verifier } = await withSignedReceipt();
		const clock = () => now;
		await approvalsDb(workspace, async (db) => {
			expect(
				await redeemTrackApprovalReceipt(
					db,
					"other-workspace",
					target,
					"run",
					token,
					verifier,
					clock,
				),
			).toBeNull();
			expect(
				await redeemTrackApprovalReceipt(
					db,
					workspaceId,
					{ ...target, issueVersion: target.issueVersion + 1 },
					"run",
					token,
					verifier,
					clock,
				),
			).toBeNull();
			expect(
				await redeemTrackApprovalReceipt(
					db,
					workspaceId,
					{ ...target, id: "another-approval" },
					"run",
					token,
					verifier,
					clock,
				),
			).toBeNull();
			expect(
				await redeemTrackApprovalReceipt(
					db,
					workspaceId,
					target,
					"run",
					token,
					{ ...verifier, audience: "other-executor" },
					clock,
				),
			).toBeNull();
			expect(
				await redeemTrackApprovalReceipt(
					db,
					workspaceId,
					target,
					"run",
					token,
					{ ...verifier, keys: new Map() },
					clock,
				),
			).toBeNull();
			expect(consumeApproval(db, target, "unsigned-run", now)).toBeNull();
			const source = readActiveApproval(db, target.issueId, target.lane, target.bindingId, now);
			if (!source?.receiptId) throw new Error("Missing stored receipt");
			db.update(schema.issueApprovals)
				.set({ receiptId: "different-receipt" })
				.where(eq(schema.issueApprovals.id, target.id))
				.run();
			expect(
				await redeemTrackApprovalReceipt(db, workspaceId, target, "run", token, verifier, clock),
			).toBeNull();
			db.update(schema.issueApprovals)
				.set({ receiptId: source.receiptId })
				.where(eq(schema.issueApprovals.id, target.id))
				.run();
			const consumed = await Promise.all(
				["run-1", "run-2"].map((runId) =>
					redeemTrackApprovalReceipt(db, workspaceId, target, runId, token, verifier, clock),
				),
			);
			expect(consumed.filter(Boolean)).toHaveLength(1);
			expect(consumed.find(Boolean)).toMatchObject({ id: target.id, consumedAt: now });
		});
		const rows = await approvalRows(workspace, target.issueId);
		expect(["run-1", "run-2"]).toContain(rows[0]?.consumedBy);
	});

	it("leaves a replacement approval untouched when the old signed receipt is presented", async () => {
		const { workspace, admin, issue, target, workspaceId, now, token, verifier } =
			await withSignedReceipt();
		const replacement = approvalArgs(issue);
		await admin.apply({ name: "issue.approve", args: replacement });
		expect(
			await approvalsDb(workspace, (db) =>
				redeemTrackApprovalReceipt(
					db,
					workspaceId,
					target,
					"stale-run",
					token,
					verifier,
					() => now,
				),
			),
		).toBeNull();
		expect(await lookup(workspace, issue.id, now)).toMatchObject({
			id: replacement.id,
			consumedAt: null,
			receiptId: null,
		});
	});

	it("requires the literal token type and the current trusted key", async () => {
		const { workspace, target, workspaceId, now, token, verifier, privateKey, keyId } =
			await withSignedReceipt();
		const wrongType = await new SignJWT(decodeJwt(token))
			.setProtectedHeader({
				alg: "Ed25519",
				typ: "application/gateweave-approval-v1+jwt",
				kid: keyId,
			})
			.sign(privateKey);
		expect(
			await approvalsDb(workspace, (db) =>
				redeemTrackApprovalReceipt(
					db,
					workspaceId,
					target,
					"wrong-type",
					wrongType,
					verifier,
					() => now,
				),
			),
		).toBeNull();

		let checks = 0;
		const clock = () => {
			if (++checks === 3) verifier.keys = new Map();
			return now;
		};
		expect(
			await approvalsDb(workspace, (db) =>
				redeemTrackApprovalReceipt(db, workspaceId, target, "key-removed", token, verifier, clock),
			),
		).toBeNull();
		expect(checks).toBe(3);
		expect((await approvalRows(workspace, target.issueId))[0]?.consumedAt).toBeNull();
	});

	it("refuses a receipt that expires during verification", async () => {
		const { workspace, target, workspaceId, now, token, verifier } = await withSignedReceipt();
		const [row] = await approvalRows(workspace, target.issueId);
		const expires = row?.receiptExpiresAt;
		if (expires == null) throw new Error("Missing reserved receipt expiry");
		let checks = 0;
		const clock = () => (++checks === 3 ? expires : now);
		expect(
			await approvalsDb(workspace, (db) =>
				redeemTrackApprovalReceipt(db, workspaceId, target, "late-run", token, verifier, clock),
			),
		).toBeNull();
		expect(checks).toBe(3);
		expect((await approvalRows(workspace, target.issueId))[0]?.consumedAt).toBeNull();
	});
});
