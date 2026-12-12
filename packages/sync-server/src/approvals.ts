/**
 * Issue approvals: a human owner or admin's durable yes on one exact issue revision, for one
 * lane and binding, until its expiry. The rows are internal to the workspace object — nothing
 * replicates them to replicas — and they are the evidence: who approved, what revision they
 * saw, and who revoked. The cross-product evidence adapter that will read them for other
 * products is a separate slice; so are holds.
 *
 * Authority is two independent checks on purpose. `isAdminRole` decides what owners and admins
 * may do across the workspace, and the person check decides what no agent may ever do, however
 * the role model evolves: an approval is a human act, so both must pass.
 */
import type { MutationArgs } from "@gateweave/track-protocol";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "./db/schema";
import { isActiveAgentMember } from "./lanes";
import type { Actor } from "./mutations";
import { MutationRejected } from "./rejected";
import type { Db } from "./state";

export type IssueApprovalRow = typeof schema.issueApprovals.$inferSelect;

function findIssue(db: Db, issueId: string): typeof schema.issues.$inferSelect | undefined {
	return db.select().from(schema.issues).where(eq(schema.issues.id, issueId)).get();
}

/** The active approval row for the triple, whatever its freshness: supersession rewrites it. */
export function findActiveApproval(
	db: Db,
	issueId: string,
	lane: string,
	bindingId: string,
): IssueApprovalRow | undefined {
	return db
		.select()
		.from(schema.issueApprovals)
		.where(
			and(
				eq(schema.issueApprovals.issueId, issueId),
				eq(schema.issueApprovals.lane, lane),
				eq(schema.issueApprovals.bindingId, bindingId),
				isNull(schema.issueApprovals.revokedAt),
			),
		)
		.get();
}

/**
 * The live-ownership predicate write and read share: the registration exists, is not
 * revoked, fronts exactly this lane and binding, its member is still an active agent, and
 * the issue is still assigned to that member. Admission asks it before any write; the
 * lookup asks it of every read. One definition, so the two can never drift apart.
 */
function ownershipLive(
	db: Db,
	registration: typeof schema.laneRegistrations.$inferSelect | undefined,
	lane: string,
	bindingId: string,
	issue: { assigneeId: string | null },
): boolean {
	if (!registration || registration.revokedAt !== null) return false;
	if (registration.lane !== lane || registration.bindingId !== bindingId) return false;
	if (!isActiveAgentMember(db, registration.agentMemberId)) return false;
	return issue.assigneeId === registration.agentMemberId;
}

/**
 * The fail-closed internal lookup: the approval only when it is alive right now — not revoked,
 * not expired, and still naming the issue's current revision. Anything less is no approval:
 * an edit, an archive, a deletion, an expiry one millisecond past all read the same, because
 * the reader compares rather than trusts.
 */
export function readActiveApproval(
	db: Db,
	issueId: string,
	lane: string,
	bindingId: string,
	now: number,
): IssueApprovalRow | null {
	const row = findActiveApproval(db, issueId, lane, bindingId);
	if (!row) return null;
	if (row.expiresAt <= now) return null;
	const issue = findIssue(db, issueId);
	if (!issue || issue.deletedAt !== null) return null;
	// Work eligibility's rule, reading the same: an approval of an intake request or an
	// archived issue is no approval, however exact its pin.
	if (issue.intake || issue.archivedAt !== null) return null;
	if (issue.version !== row.issueVersion) return null;
	// Ownership: the approval is alive only while the generation it pins is. A generationless
	// row — written before lanes existed — has no owner at all and reads dead. A revoked or
	// retargeted generation, a member removed or re-roled, and a reassignment of the issue
	// away from the lane's member all read the same: no dispatch approval.
	if (row.registrationGeneration === null) return null;
	const registration = db
		.select()
		.from(schema.laneRegistrations)
		.where(eq(schema.laneRegistrations.generation, row.registrationGeneration))
		.get();
	if (!ownershipLive(db, registration, row.lane, row.bindingId, issue)) return null;
	return row;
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
	// The pin names a live registration of this exact lane and binding: an approval of a
	// lane nobody owns is meaningless from its first moment, and one naming another lane's
	// generation is a caller bug, not ownership.
	const registration = db
		.select()
		.from(schema.laneRegistrations)
		.where(eq(schema.laneRegistrations.generation, args.registrationGeneration))
		.get();
	if (!registration || registration.revokedAt !== null) {
		throw new MutationRejected(
			"invalid",
			"The approval must pin a live lane registration generation",
		);
	}
	if (registration.lane !== args.lane || registration.bindingId !== args.bindingId) {
		throw new MutationRejected(
			"invalid",
			"The pinned registration fronts a different lane or binding",
		);
	}
	// The same predicate the lookup will ask, answered before anything is superseded: an
	// approval that would read dead the moment it lands — member re-roled, issue assigned
	// away — is refused as invalid, so a bad request can never consume a good grant's row.
	if (!ownershipLive(db, registration, args.lane, args.bindingId, issue)) {
		throw new MutationRejected(
			"invalid",
			"The lane's member does not hold this issue; assign it before approving",
		);
	}
	if (args.expiresAt <= now) {
		throw new MutationRejected("invalid", "An approval's expiry must be in the future");
	}
	const existing = findActiveApproval(db, args.issueId, args.lane, args.bindingId);
	if (existing) {
		db.update(schema.issueApprovals)
			.set({ revokedAt: now, revokedBy: actor.member.userId })
			.where(eq(schema.issueApprovals.id, existing.id))
			.run();
	}
	db.insert(schema.issueApprovals)
		.values({
			id: args.id,
			issueId: args.issueId,
			issueVersion: args.issueVersion,
			lane: args.lane,
			bindingId: args.bindingId,
			registrationGeneration: args.registrationGeneration,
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
