/**
 * Lane registrations: the workspace's one authoritative answer to which agent member fronts
 * a lane and binding. The rows are internal to the workspace object — nothing replicates
 * them — and they are evidence: who registered, who revoked, and which generation an
 * approval pinned. The generation is random and immutable; a retarget revokes one row and
 * writes another, so approvals pinned to the dead generation fail closed instead of
 * drifting onto the retarget.
 *
 * Authority is the same two independent checks as approvals: a person, and an owner or
 * admin. An agent never registers the lanes it works under, however elevated its role.
 */
import type { MutationArgs } from "@gateweave/track-protocol";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "./db/schema";
import type { Actor } from "./mutations";
import { MutationRejected } from "./rejected";
import type { Db } from "./state";

/**
 * Who retired a lane when membership did it: never a member id, so the audit always
 * distinguishes an automatic retirement from a human `lane.revoke`.
 */
export const LANE_RETIRED_BY_MEMBERSHIP = "system:membership";

export type LaneRegistrationRow = typeof schema.laneRegistrations.$inferSelect;

/** The active registration for the lane and binding, whatever its freshness. */
export function findActiveRegistration(
	db: Db,
	lane: string,
	bindingId: string,
): LaneRegistrationRow | undefined {
	return db
		.select()
		.from(schema.laneRegistrations)
		.where(
			and(
				eq(schema.laneRegistrations.lane, lane),
				eq(schema.laneRegistrations.bindingId, bindingId),
				isNull(schema.laneRegistrations.revokedAt),
			),
		)
		.get();
}

/**
 * The fail-closed ownership read: the registration only while it is alive — not revoked —
 * and the member behind it is still an active agent of the workspace. A member removed or
 * re-roled reads exactly like a revoked registration, because the reader compares the
 * current membership rather than trusting what the row once saw.
 */
export function readActiveRegistration(
	db: Db,
	lane: string,
	bindingId: string,
): LaneRegistrationRow | null {
	const row = findActiveRegistration(db, lane, bindingId);
	if (!row) return null;
	if (!isActiveAgentMember(db, row.agentMemberId)) return null;
	return row;
}

export function isActiveAgentMember(db: Db, memberId: string): boolean {
	const member = db.select().from(schema.members).where(eq(schema.members.userId, memberId)).get();
	return member !== undefined && member.removedAt === null && member.role === "agent";
}

/**
 * Registers the generation inside the mutation's transaction. The member must be an active
 * agent of the workspace at write time — the row names an agent's lane, and anything else
 * is a mistake caught early. The two unique indexes are checked as typed conflicts first,
 * so a caller learns which invariant it hit rather than a bare constraint failure.
 */
export function registerLane(
	db: Db,
	now: number,
	actor: Actor,
	args: MutationArgs<"lane.register">,
): void {
	const taken = db
		.select({ generation: schema.laneRegistrations.generation })
		.from(schema.laneRegistrations)
		.where(eq(schema.laneRegistrations.generation, args.id))
		.get();
	if (taken) {
		throw new MutationRejected("conflict", "A registration with this id already exists");
	}
	const member = db
		.select()
		.from(schema.members)
		.where(eq(schema.members.userId, args.agentMemberId))
		.get();
	if (!member || member.removedAt !== null) {
		throw new MutationRejected("not_found", "Agent member not found");
	}
	if (member.role !== "agent") {
		throw new MutationRejected(
			"invalid",
			"Only an agent member fronts a lane; people act through their own authority",
		);
	}
	// Lane and binding are each unique alone, as the consumer pairs them one-to-one: a lane
	// two bindings claim, or a binding two lanes share, is an ambiguity no admission survives.
	const laneTaken = db
		.select({ generation: schema.laneRegistrations.generation })
		.from(schema.laneRegistrations)
		.where(
			and(eq(schema.laneRegistrations.lane, args.lane), isNull(schema.laneRegistrations.revokedAt)),
		)
		.get();
	if (laneTaken) {
		throw new MutationRejected(
			"conflict",
			"This lane already has an active registration; revoke it first",
		);
	}
	const bindingTaken = db
		.select({ generation: schema.laneRegistrations.generation })
		.from(schema.laneRegistrations)
		.where(
			and(
				eq(schema.laneRegistrations.bindingId, args.bindingId),
				isNull(schema.laneRegistrations.revokedAt),
			),
		)
		.get();
	if (bindingTaken) {
		throw new MutationRejected(
			"conflict",
			"This binding already has an active registration; revoke it first",
		);
	}
	const memberActive = db
		.select({ generation: schema.laneRegistrations.generation })
		.from(schema.laneRegistrations)
		.where(
			and(
				eq(schema.laneRegistrations.agentMemberId, args.agentMemberId),
				isNull(schema.laneRegistrations.revokedAt),
			),
		)
		.get();
	if (memberActive) {
		throw new MutationRejected(
			"conflict",
			"This member already fronts another lane; a member fronts at most one at a time",
		);
	}
	db.insert(schema.laneRegistrations)
		.values({
			generation: args.id,
			lane: args.lane,
			bindingId: args.bindingId,
			agentMemberId: args.agentMemberId,
			registeredBy: actor.member.userId,
			createdAt: now,
			revokedAt: null,
			revokedBy: null,
		})
		.run();
}

/**
 * Revokes a registration by its generation. Revocation stays possible whatever happens to
 * the member — the row is evidence — so nothing here requires the member at all. What it
 * kills is immediate: every approval pinned to this generation reads dead from the same
 * moment.
 */
export function revokeLane(
	db: Db,
	now: number,
	actor: Actor,
	args: MutationArgs<"lane.revoke">,
): void {
	const row = db
		.select()
		.from(schema.laneRegistrations)
		.where(eq(schema.laneRegistrations.generation, args.id))
		.get();
	if (!row) throw new MutationRejected("not_found", "Registration not found");
	if (row.revokedAt !== null) {
		throw new MutationRejected("conflict", "Registration is already revoked");
	}
	db.update(schema.laneRegistrations)
		.set({ revokedAt: now, revokedBy: actor.member.userId })
		.where(eq(schema.laneRegistrations.generation, row.generation))
		.run();
}

/**
 * Retires every active registration of a member, inside the caller's write. Membership
 * transitions — removal, the loss of the agent role, forgetting — run this in the same
 * transaction as the membership change itself, so a generation dies with the authority it
 * stood on and nothing can revive it: re-adding or re-roling the same user id writes a new
 * member, never a live registration. Attribution is the sentinel, never a person.
 */
export function retireMemberLanes(db: Db, memberId: string, now: number): void {
	db.update(schema.laneRegistrations)
		.set({ revokedAt: now, revokedBy: LANE_RETIRED_BY_MEMBERSHIP })
		.where(
			and(
				eq(schema.laneRegistrations.agentMemberId, memberId),
				isNull(schema.laneRegistrations.revokedAt),
			),
		)
		.run();
}
