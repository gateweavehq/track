import { isAdminRole } from "@gateweave/track-protocol";
import { db, getAuth } from "./auth";
import { findMembership, workspaceStub } from "./workspaces";

/**
 * The gateway to a workspace's rule preview. Membership is checked against D1 here; the
 * Durable Object checks the member's current role again before evaluating the draft.
 */
export async function ruleAccess(slug: string, request: Request) {
	const session = await getAuth().api.getSession({ headers: request.headers });
	const membership = session && (await findMembership(db, slug, session.user.id));
	if (!membership) return null;
	return {
		member: membership.profile,
		admin: isAdminRole(membership.profile.role),
		stub: workspaceStub(membership),
	};
}
