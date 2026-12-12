/**
 * Browser approvals pin one issue revision, lane and binding for a single dispatch run.
 * The workspace keeps the approver, consumption and revocation as internal evidence.
 * Dispatch will call consumeApproval in the next slice.
 */
import { MAX_APPROVAL_TTL_MS, type MutationArgs } from "@gateweave/track-protocol";
import { and, eq, gt, gte, inArray, isNull } from "drizzle-orm";
import * as schema from "./db/schema";
import type { Actor } from "./mutations";
import { MutationRejected } from "./rejected";
import type { Db } from "./state";

export type IssueApprovalRow = typeof schema.issueApprovals.$inferSelect;

type ApprovalTarget = Pick<IssueApprovalRow, "id" | "issueId" | "lane" | "bindingId">;
type ReceiptReservation = Pick<
	IssueApprovalRow,
	| "receiptId"
	| "receiptIssuer"
	| "receiptAudience"
	| "receiptActionHash"
	| "receiptIssuedAt"
	| "receiptExpiresAt"
>;

function findIssue(db: Db, issueId: string): typeof schema.issues.$inferSelect | undefined {
	return db.select().from(schema.issues).where(eq(schema.issues.id, issueId)).get();
}

function unrevokedApproval(issueId: string, lane: string, bindingId: string) {
	const { issueApprovals } = schema;
	return and(
		eq(issueApprovals.issueId, issueId),
		eq(issueApprovals.lane, lane),
		eq(issueApprovals.bindingId, bindingId),
		isNull(issueApprovals.revokedAt),
	);
}

/** Includes consumed or expired evidence so a fresh approval can supersede it. */
export function findActiveApproval(
	db: Db,
	issueId: string,
	lane: string,
	bindingId: string,
): IssueApprovalRow | undefined {
	return db
		.select()
		.from(schema.issueApprovals)
		.where(unrevokedApproval(issueId, lane, bindingId))
		.get();
}

function liveApproval(db: Db, issueId: string, lane: string, bindingId: string, now: number) {
	const { issueApprovals, issues } = schema;
	const currentVersion = db
		.select({ version: issues.version })
		.from(issues)
		.where(
			and(
				eq(issues.id, issueId),
				isNull(issues.deletedAt),
				isNull(issues.archivedAt),
				eq(issues.intake, false),
			),
		);
	return and(
		unrevokedApproval(issueId, lane, bindingId),
		gt(issueApprovals.expiresAt, now),
		inArray(issueApprovals.issueVersion, currentVersion),
		isNull(issueApprovals.consumedAt),
	);
}

export function readActiveApproval(
	db: Db,
	issueId: string,
	lane: string,
	bindingId: string,
	now: number,
): IssueApprovalRow | null {
	return (
		db
			.select()
			.from(schema.issueApprovals)
			.where(liveApproval(db, issueId, lane, bindingId, now))
			.get() ?? null
	);
}

/** Lock issuance to this exact live decision before signing outside the storage write. */
export function reserveApprovalReceipt(
	db: Db,
	expected: ApprovalTarget,
	receipt: { [K in keyof ReceiptReservation]: NonNullable<ReceiptReservation[K]> },
	now: number,
): boolean {
	const { issueApprovals } = schema;
	const { id, issueId, lane, bindingId } = expected;
	return !!db
		.update(issueApprovals)
		.set(receipt)
		.where(
			and(
				eq(issueApprovals.id, id),
				liveApproval(db, issueId, lane, bindingId, now),
				gte(issueApprovals.expiresAt, receipt.receiptExpiresAt),
				isNull(issueApprovals.receiptId),
			),
		)
		.returning({ id: issueApprovals.id })
		.get();
}

/** A replacement approval cannot authorize a dispatch pinned to an earlier decision. */
export function consumeApproval(
	db: Db,
	expected: ApprovalTarget,
	runId: string,
	now: number,
): IssueApprovalRow | null {
	const { id, issueId, lane, bindingId } = expected;
	return (
		db
			.update(schema.issueApprovals)
			.set({ consumedAt: now, consumedBy: runId })
			.where(and(eq(schema.issueApprovals.id, id), liveApproval(db, issueId, lane, bindingId, now)))
			.returning()
			.get() ?? null
	);
}

/**
 * Records the approval inside the mutation's transaction. The approver names the revision they
 * reviewed and the write refuses any other, so the pin is atomic with the check: no edit can
 * land between them. Approving again supersedes the active row for the same triple in the same
 * write; the superseded row keeps its evidence rather than disappearing.
 */
export function approveIssue(
	db: Db,
	now: number,
	actor: Actor,
	args: MutationArgs<"issue.approve">,
): void {
	// The id is the approval's identity, before anything else: a second use — however the
	// mutation carrying it is numbered — is a typed conflict, checked inside the transaction
	// so no supersession can consume the existing rows' evidence first.
	const taken = db
		.select({ id: schema.issueApprovals.id })
		.from(schema.issueApprovals)
		.where(eq(schema.issueApprovals.id, args.id))
		.get();
	if (taken) throw new MutationRejected("conflict", "An approval with this id already exists");
	const issue = findIssue(db, args.issueId);
	if (!issue || issue.deletedAt !== null)
		throw new MutationRejected("not_found", "Issue not found");
	// The same eligibility work runs hold: neither an intake request nor an archived issue is
	// a live issue in its team's workflow, and neither can carry an approval.
	if (issue.intake || issue.archivedAt !== null) {
		throw new MutationRejected(
			"invalid",
			"An approval belongs on a live issue in its team's workflow",
		);
	}
	if (issue.version !== args.issueVersion) {
		throw new MutationRejected(
			"conflict",
			"The issue changed since this revision; review the current one before approving",
		);
	}
	if (args.expiresAt <= now) {
		throw new MutationRejected("invalid", "An approval's expiry must be in the future");
	}
	if (args.expiresAt > now + MAX_APPROVAL_TTL_MS) {
		throw new MutationRejected("invalid", "An approval may last at most seven days");
	}
	db.update(schema.issueApprovals)
		.set({ revokedAt: now, revokedBy: actor.member.userId })
		.where(unrevokedApproval(args.issueId, args.lane, args.bindingId))
		.run();
	db.insert(schema.issueApprovals)
		.values({
			id: args.id,
			issueId: args.issueId,
			issueVersion: args.issueVersion,
			lane: args.lane,
			bindingId: args.bindingId,
			approvedBy: actor.member.userId,
			createdAt: now,
			expiresAt: args.expiresAt,
			revokedAt: null,
			revokedBy: null,
		})
		.run();
}

/**
 * Revokes an approval by its id. Revocation is a human act too, and it must stay possible
 * whatever happens to the issue — the row outlives its issue by design, so nothing here
 * requires the issue at all.
 */
export function revokeApproval(
	db: Db,
	now: number,
	actor: Actor,
	args: MutationArgs<"issue.revokeApproval">,
): void {
	const row = db
		.select()
		.from(schema.issueApprovals)
		.where(eq(schema.issueApprovals.id, args.id))
		.get();
	if (!row) throw new MutationRejected("not_found", "Approval not found");
	if (row.revokedAt !== null) throw new MutationRejected("conflict", "Approval is already revoked");
	db.update(schema.issueApprovals)
		.set({ revokedAt: now, revokedBy: actor.member.userId })
		.where(eq(schema.issueApprovals.id, row.id))
		.run();
}
