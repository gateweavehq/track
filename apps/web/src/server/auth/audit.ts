import type { GatewayAuditEvent } from "@gateweave/track-protocol";
import * as v from "valibot";
import { rejectArrays } from "#/lib/server-input";

/**
 * Better Auth's changes to who belongs to a workspace, turned into events for its audit log
 * (`@gateweave/track-protocol`'s audit.ts). Its organization hooks are told whom a change was
 * done to, but not who did it, so the events are made in the after hook, from the session and
 * what the path answered. What a change replaced, a role or a name, is read before it is made.
 */

/** The paths whose changes the audit log records, and what each answers. */
const answers = {
	"/organization/invite-member": rejectArrays(
		v.object({
			id: v.string(),
			email: v.string(),
			role: v.string(),
			organizationId: v.string(),
		}),
	),
	"/organization/cancel-invitation": rejectArrays(
		v.object({
			id: v.string(),
			email: v.string(),
			organizationId: v.string(),
		}),
	),
	"/organization/accept-invitation": rejectArrays(
		v.object({
			member: rejectArrays(
				v.object({ userId: v.string(), organizationId: v.string(), role: v.string() }),
			),
		}),
	),
	"/organization/remove-member": rejectArrays(
		v.object({
			member: rejectArrays(v.object({ userId: v.string(), organizationId: v.string() })),
		}),
	),
	"/organization/update-member-role": rejectArrays(
		v.object({
			userId: v.string(),
			organizationId: v.string(),
			role: v.string(),
		}),
	),
	"/organization/leave": rejectArrays(v.object({ userId: v.string(), organizationId: v.string() })),
	"/organization/update": rejectArrays(
		v.object({ id: v.string(), name: v.string(), slug: v.string() }),
	),
};

type AuditedPath = keyof typeof answers;

export function isAuditedPath(path: string | undefined): path is AuditedPath {
	return path !== undefined && Object.hasOwn(answers, path);
}

/** What a change replaced, read before it was made. */
export interface Replaced {
	role?: string;
	name?: string;
	slug?: string;
}

export interface WorkspaceEvent {
	workspaceId: string;
	event: GatewayAuditEvent;
}

/**
 * The event for what an audited path did, from what it answered: null when it changed nothing,
 * as when it answered with an error.
 */
export function auditEventOf(
	path: AuditedPath,
	answer: unknown,
	actorId: string,
	{ body, replaced }: { body?: unknown; replaced?: Replaced | undefined } = {},
): WorkspaceEvent | null {
	const event = (
		workspaceId: string,
		action: GatewayAuditEvent["action"],
		target: GatewayAuditEvent["target"],
		detail: Record<string, string | boolean> = {},
	): WorkspaceEvent => ({ workspaceId, event: { actorId, action, target, detail } });

	switch (path) {
		case "/organization/invite-member": {
			const invitation = v.safeParse(answers[path], answer);
			if (!invitation.success) return null;
			const { id, email, role, organizationId } = invitation.output;
			const resent = v.safeParse(rejectArrays(v.object({ resend: v.literal(true) })), body).success;
			return event(
				organizationId,
				"invitation.created",
				{ type: "invitation", id, label: email.toLowerCase() },
				{ role, ...(resent && { resent: true }) },
			);
		}
		case "/organization/cancel-invitation": {
			const invitation = v.safeParse(answers[path], answer);
			if (!invitation.success) return null;
			const { id, email, organizationId } = invitation.output;
			return event(organizationId, "invitation.canceled", {
				type: "invitation",
				id,
				label: email.toLowerCase(),
			});
		}
		case "/organization/accept-invitation": {
			const accepted = v.safeParse(answers[path], answer);
			if (!accepted.success) return null;
			const { userId, organizationId, role } = accepted.output.member;
			return event(organizationId, "member.joined", member(userId), { role });
		}
		case "/organization/remove-member": {
			const removed = v.safeParse(answers[path], answer);
			if (!removed.success) return null;
			const { userId, organizationId } = removed.output.member;
			return event(organizationId, "member.removed", member(userId));
		}
		case "/organization/update-member-role": {
			const updated = v.safeParse(answers[path], answer);
			if (!updated.success) return null;
			const { userId, organizationId, role } = updated.output;
			if (replaced?.role === role) return null;
			return event(organizationId, "member.roleChanged", member(userId), {
				...(replaced?.role && { from: replaced.role }),
				to: role,
			});
		}
		case "/organization/leave": {
			const left = v.safeParse(answers[path], answer);
			if (!left.success) return null;
			const { userId, organizationId } = left.output;
			return event(organizationId, "member.left", member(userId));
		}
		case "/organization/update": {
			const workspace = v.safeParse(answers[path], answer);
			if (!workspace.success) return null;
			const { id, name, slug } = workspace.output;
			// Only what the request asked to change, as what it replaced may not be known.
			const asked = v.safeParse(
				rejectArrays(
					v.object({
						data: rejectArrays(v.partial(v.object({ name: v.unknown(), slug: v.unknown() }))),
					}),
				),
				body,
			);
			const data = asked.success ? asked.output.data : {};
			const detail: Record<string, string> = {};
			if ("name" in data && replaced?.name !== name) {
				Object.assign(
					detail,
					{ name },
					replaced?.name !== undefined && { previousName: replaced.name },
				);
			}
			if ("slug" in data && replaced?.slug !== slug) {
				Object.assign(
					detail,
					{ slug },
					replaced?.slug !== undefined && { previousSlug: replaced.slug },
				);
			}
			if (Object.keys(detail).length === 0) return null;
			return event(id, "workspace.updated", { type: "workspace", id, label: name }, detail);
		}
	}
}

function member(userId: string): GatewayAuditEvent["target"] {
	return { type: "member", id: userId, label: null };
}
