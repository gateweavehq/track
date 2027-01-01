import { isAdminRole, isTimeZone } from "@gateweave/track-protocol";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import * as v from "valibot";
import { serverInput } from "./server-input";

/**
 * The signed-in user's membership in the workspace with this slug. `null` means signed in but
 * not a member (or no such workspace); the `signedOut` sentinel means no session at all, which
 * the route turns into the sign-in redirect. Opening a workspace page used to ask the server
 * twice - once for the session alone, once here, where the session is resolved again - and the
 * two round trips were serial, because a route's loader only starts when its beforeLoad has
 * finished. The sentinel lets one call answer both, with the session resolved once. Nothing is
 * cached anywhere: the answer is fresh for this one page open, and a signed-out visitor can
 * never read a workspace out of it.
 */
export const getWorkspace = createServerFn({ method: "GET" })
	.validator(serverInput(v.pipe(v.string(), v.minCodePoints(1))))
	.handler(async ({ data: slug }) => {
		const { getAuth, db } = await import("#/server/auth");
		const auth = getAuth();
		const { findMembership } = await import("#/server/workspaces");
		const { demoEnabled } = await import("#/server/demo/mode");
		const { legalLinks } = await import("#/server/legal");
		const session = await auth.api.getSession({ headers: getRequestHeaders() });
		if (!session) return { signedOut: true as const };
		const membership = await findMembership(db, slug, session.user.id);
		if (!membership) return null;
		const legal = legalLinks();
		const { workspaceFlags } = await import("#/server/flags");
		const flags = await workspaceFlags(membership.workspaceId);
		return {
			id: membership.workspaceId,
			name: membership.workspaceName,
			userId: session.user.id,
			role: membership.profile.role,
			// A sandbox is deleted a day after its visitor was made (server/demo/cleanup.ts).
			...(demoEnabled() && {
				demo: true,
				demoCreatedAt: new Date(session.user.createdAt).getTime(),
			}),
			...(legal && { legal }),
			// Only what this server turned on, so one with no flag store adds nothing here.
			...(flags && { flags }),
		};
	});

const slugInput = v.pipe(v.string(), v.minCodePoints(1));
const guideInput = v.union([
	slugInput,
	v.object({ slug: slugInput, timeZone: v.optional(v.pipe(v.string(), v.maxLength(64))) }),
]);

/**
 * Adds the guided start to the workspace with this slug: a team named after it, and a few issues
 * that show Track by doing, assigned to the caller. For admins; a workspace gets it once.
 */
export const startGuidedTeam = createServerFn({ method: "POST" })
	.validator(serverInput(guideInput))
	.handler(async ({ data }) => {
		// A tab opened before the zone came along sends the slug alone.
		const { slug, timeZone } =
			typeof data === "string" ? { slug: data, timeZone: undefined } : data;
		const { getAuth, db, mcpResource } = await import("#/server/auth");
		const { findMembership } = await import("#/server/workspaces");
		const { startGuide } = await import("#/server/starter");
		const session = await getAuth().api.getSession({ headers: getRequestHeaders() });
		const membership = session && (await findMembership(db, slug, session.user.id));
		if (!membership) return { ok: false as const, message: "Workspace not found" };
		if (!isAdminRole(membership.profile.role)) {
			return { ok: false as const, message: "Only workspace admins can add teams" };
		}
		return startGuide(
			{
				id: membership.workspaceId,
				name: membership.workspaceName,
				jurisdiction: membership.jurisdiction,
			},
			membership.profile,
			mcpResource ?? null,
			// The browser names it, so one this server does not know is left out.
			timeZone && isTimeZone(timeZone) ? timeZone : undefined,
		);
	});
