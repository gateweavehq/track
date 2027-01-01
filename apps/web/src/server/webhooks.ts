import { isAdminRole, type WebhookInput } from "@gateweave/track-protocol";
import type { WorkspaceLink } from "@gateweave/track-sync-server";
import { appOrigin, db, getAuth } from "./auth";
import { demoEnabled } from "./demo/mode";
import { mailer } from "./email";
import { limitWebhookTests } from "./rate-limit";
import { findMembership, workspaceStub } from "./workspaces";

/**
 * The gateway to a workspace's webhooks. Membership is checked against D1 here; the Durable
 * Object then refuses anyone who is not an admin, given the verified member.
 */
export async function webhookAccess(slug: string, request: Request) {
	const session = await getAuth().api.getSession({ headers: request.headers });
	const membership = session && (await findMembership(db, slug, session.user.id));
	if (!membership) return null;
	const link: WorkspaceLink = { id: membership.workspaceId, slug, origin: appOrigin(request) };
	return {
		member: membership.profile,
		admin: isAdminRole(membership.profile.role),
		verified: session.user.emailVerified,
		link,
		stub: workspaceStub(membership),
	};
}

/**
 * The public demo sends no webhooks: anyone can make a sandbox there, and it should not post to
 * URLs on their behalf.
 */
export const webhooksEnabled = () => !demoEnabled();

type Access = NonNullable<Awaited<ReturnType<typeof webhookAccess>>>;

/** Adds a webhook. Where this server sends email, its admin has confirmed their address first. */
export function addWebhook(found: Access, input: WebhookInput) {
	if (mailer && !found.verified) {
		return {
			ok: false as const,
			reason: "forbidden" as const,
			message: "Confirm your email address before you add a webhook",
		};
	}
	return found.stub.createWebhook(found.member, found.link, input);
}

/** Queues a test delivery, within the tests a workspace can ask for. */
export async function sendTestDelivery(found: Access, id: string) {
	// Only an admin's tests count: anyone else is refused by the workspace, and uses nothing.
	if (found.admin) {
		const allowance = await limitWebhookTests(found.link.id);
		if (!allowance.allowed) {
			const minutes = Math.ceil((allowance.retryAfter ?? 60) / 60);
			return {
				ok: false as const,
				reason: "forbidden" as const,
				message: `This workspace has sent a lot of test deliveries. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`,
			};
		}
	}
	return found.stub.testWebhook(found.member, found.link, id);
}
