import { isAdminRole, type MemberRole, type PersonRole } from "@gateweave/track-protocol";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import * as v from "valibot";
import { invitationLink } from "./invitation-link";
import { serverInput } from "./server-input";

/**
 * The invitation behind an invitation link, and who is signed in, if anyone. Works signed out,
 * so the page can say who invited whom before asking the recipient to sign in.
 */
export const previewInvitation = createServerFn({ method: "POST" })
	.validator(serverInput(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(128))))
	.handler(async ({ data: invitationId }) => {
		const { getAuth, db, emailEnabled } = await import("#/server/auth");
		const auth = getAuth();
		const { findPendingInvitation } = await import("#/server/workspaces");
		const [invitation, session] = await Promise.all([
			findPendingInvitation(db, invitationId),
			auth.api.getSession({ headers: getRequestHeaders() }),
		]);
		const { endedWithInviter } = await import("#/server/auth/invitations");
		return {
			invitation,
			/** Whether it ended because its sender may not invite any more. */
			inviterGone: !invitation && (await endedWithInviter(db, invitationId)),
			viewer: session
				? { email: session.user.email, emailVerified: session.user.emailVerified }
				: null,
			// Where the server can email, accepting requires a verified address (see auth config).
			verificationRequired: emailEnabled,
		};
	});

export interface WorkspaceMember {
	/** Better Auth's id for the membership, which its member endpoints take. */
	memberId: string;
	userId: string;
	name: string;
	email: string;
	image: string | null;
	role: PersonRole;
	joinedAt: number;
}

export interface PendingInvitation {
	id: string;
	email: string;
	role: PersonRole;
	expiresAt: number;
	/** The name of whoever sent it. */
	invitedBy: string;
}

/**
 * The people in the workspace with this slug, from D1, which owns membership. Agents are listed
 * with their keys, for admins, by `getWorkspaceAgents`. Pending invitations come along only for
 * those who can invite. Null if the caller is not a member.
 */
export const getWorkspaceMembers = createServerFn({ method: "GET" })
	.validator(serverInput(v.pipe(v.string(), v.minCodePoints(1))))
	.handler(async ({ data: slug }) => {
		const { getAuth, db, emailEnabled } = await import("#/server/auth");
		const auth = getAuth();
		const { findMembership } = await import("#/server/workspaces");
		const { toPersonRole, toRole } = await import("#/server/roles");
		const headers = getRequestHeaders();
		const session = await auth.api.getSession({ headers });
		const membership = session && (await findMembership(db, slug, session.user.id));
		if (!membership) return null;

		const organizationId = membership.workspaceId;
		const { members } = await auth.api.listMembers({
			query: { organizationId, limit: 1000 },
			headers,
		});
		const canInvite = isAdminRole(membership.profile.role);
		const invitations = canInvite
			? await auth.api.listInvitations({ query: { organizationId }, headers })
			: [];
		const { invitersOf } = await import("#/server/auth/invitations");
		const inviters = canInvite ? await invitersOf(db, organizationId) : new Map<string, string>();
		const now = Date.now();
		const { invitationEmailsSpent } = await import("#/server/rate-limit");
		const verified = canInvite && emailEnabled && session.user.emailVerified;
		const spent = verified && (await invitationEmailsSpent(session.user.id));

		return {
			emailEnabled,
			// Matches when the server emails an invitation (see sendInvitationEmail).
			inviteByEmail: verified && !spent,
			invitationEmailsSpent: spent,
			members: members
				.filter((member) => toRole(member.role) !== "agent")
				.map(
					(member): WorkspaceMember => ({
						memberId: member.id,
						userId: member.userId,
						name: member.user.name,
						email: member.user.email,
						image: member.user.image ?? null,
						role: toPersonRole(member.role),
						joinedAt: new Date(member.createdAt).getTime(),
					}),
				)
				.sort((a, b) => a.name.localeCompare(b.name)),
			invitations: invitations
				.filter((invitation) => invitation.status === "pending" && inviters.has(invitation.id))
				.map(
					(invitation): PendingInvitation => ({
						id: invitation.id,
						email: invitation.email,
						role: toPersonRole(invitation.role ?? "member"),
						expiresAt: new Date(invitation.expiresAt).getTime(),
						invitedBy: inviters.get(invitation.id) ?? "",
					}),
				)
				.filter((invitation) => invitation.expiresAt > now)
				.sort((a, b) => a.email.localeCompare(b.email)),
		};
	});

/** The link that opens an invitation from this deployment. Share it with the person it is for. */
export function invitationUrl(invitationId: string): string {
	return invitationLink(window.location.origin, invitationId);
}

export const ROLE_LABELS: Record<MemberRole, string> = {
	owner: "Owner",
	admin: "Admin",
	member: "Member",
	agent: "Agent",
};
