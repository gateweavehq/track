import { APIError } from "better-auth/api";
import { and, eq, gt, inArray, not, sql } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";

// "Roles and invitations" in docs/architecture.md.

/**
 * Whether the person who sent an `invitation` may still send it: an owner or admin of its workspace,
 * and an owner if it makes one. Roles are kept as a comma-separated list.
 */
export const inviterMayInvite = sql`EXISTS (
	SELECT 1 FROM member
	WHERE member.organization_id = invitation.organization_id
		AND member.user_id = invitation.inviter_id
		AND (
			instr(',' || replace(member.role, ' ', '') || ',', ',owner,') > 0
			OR (
				instr(',' || replace(member.role, ' ', '') || ',', ',admin,') > 0
				AND instr(',' || COALESCE(invitation.role, '') || ',', ',owner,') = 0
			)
		)
)`;

/**
 * Ends a workspace's pending invitations whose sender may not invite any more: removed, gone or with
 * another role. It looks at how things are now, so running it again changes nothing. A failure is
 * logged and not thrown: such an invitation admits nobody, ended or not.
 */
export async function endInvitationsWithoutInviter(
	db: Database,
	workspaceId: string,
): Promise<void> {
	const { invitation } = schema;
	try {
		await db
			.update(invitation)
			.set({ status: "canceled" })
			.where(
				and(
					eq(invitation.organizationId, workspaceId),
					eq(invitation.status, "pending"),
					not(inviterMayInvite),
				),
			)
			.run();
	} catch (error) {
		console.error("auth: ending invitations failed", error);
	}
}

/** Whether an invitation that has not run out stopped counting with its sender's right to invite. */
export async function endedWithInviter(db: Database, invitationId: string): Promise<boolean> {
	const { invitation } = schema;
	const row = await db
		.select({ id: invitation.id })
		.from(invitation)
		.where(
			and(
				eq(invitation.id, invitationId),
				inArray(invitation.status, ["pending", "canceled"]),
				gt(invitation.expiresAt, new Date()),
				not(inviterMayInvite),
			),
		)
		.get();
	return row !== undefined;
}

/** Refuses to accept an invitation whose sender may not invite any more, and says what to do. */
export async function refuseWithoutInviter(db: Database, body: unknown): Promise<void> {
	const id = (body as { invitationId?: unknown } | undefined)?.invitationId;
	if (typeof id !== "string" || !(await endedWithInviter(db, id))) return;
	throw APIError.from("FORBIDDEN", {
		code: "INVITER_CANNOT_INVITE",
		message:
			"The person who invited you can no longer invite people to this workspace. Ask someone there for a new invitation.",
	});
}

/** Who sent each pending invitation that still counts, by the invitation's id. */
export async function invitersOf(db: Database, workspaceId: string): Promise<Map<string, string>> {
	const { invitation, user } = schema;
	const rows = await db
		.select({ id: invitation.id, name: user.name })
		.from(invitation)
		.innerJoin(user, eq(invitation.inviterId, user.id))
		.where(
			and(
				eq(invitation.organizationId, workspaceId),
				eq(invitation.status, "pending"),
				inviterMayInvite,
			),
		)
		.all();
	return new Map(rows.map((row) => [row.id, row.name]));
}
