import {
	type RejectReason,
	type Webhook,
	type WebhookDelivery,
	webhookInput,
	webhookPatch,
} from "@gateweave/track-protocol";
import { maxChars, minChars } from "@gateweave/track-protocol/valibot";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import * as v from "valibot";
import { rejectArrays } from "#/lib/server-input";
import { slug, valibot } from "#/lib/validate";

export type { Webhook, WebhookDelivery } from "@gateweave/track-protocol";

/** An action's outcome, as the workspace's Durable Object decided it. */
export type WebhookOutcome<T> =
	| { ok: true; value: T }
	| { ok: false; reason: RejectReason; message: string };

export interface WorkspaceWebhooks {
	admin: boolean;
	/** False where this server sends no webhooks, as on the public demo. */
	enabled: boolean;
	webhooks: Webhook[];
	deliveries: WebhookDelivery[];
}

const id = v.pipe(v.string(), minChars(1), maxChars(64));
const webhookTarget = valibot(rejectArrays(v.object({ workspace: slug, id })));

const notMember: WebhookOutcome<never> = {
	ok: false,
	reason: "not_found",
	message: "You are no longer a member of this workspace",
};
const disabled: WebhookOutcome<never> = {
	ok: false,
	reason: "forbidden",
	message: "This server sends no webhooks",
};

async function access(workspace: string) {
	const { webhookAccess, webhooksEnabled } = await import("#/server/webhooks");
	return { access: await webhookAccess(workspace, getRequest()), enabled: webhooksEnabled() };
}

/** The workspace's webhooks and their latest deliveries, for admins. Null for non-members. */
export const getWorkspaceWebhooks = createServerFn({ method: "GET" })
	.validator(valibot(slug))
	.handler(async ({ data: workspace }): Promise<WorkspaceWebhooks | null> => {
		const { access: found, enabled } = await access(workspace);
		if (!found) return null;
		if (!found.admin) return { admin: false, enabled, webhooks: [], deliveries: [] };
		const result = await found.stub.webhooks(found.member);
		return result.ok
			? { admin: true, enabled, ...result.value }
			: { admin: false, enabled, webhooks: [], deliveries: [] };
	});

export const createWebhook = createServerFn({ method: "POST" })
	.validator(valibot(v.object({ workspace: slug, input: webhookInput })))
	.handler(async ({ data }): Promise<WebhookOutcome<{ webhook: Webhook; secret: string }>> => {
		const { access: found, enabled } = await access(data.workspace);
		if (!found) return notMember;
		if (!enabled) return disabled;
		const { addWebhook } = await import("#/server/webhooks");
		return addWebhook(found, data.input);
	});

export const updateWebhook = createServerFn({ method: "POST" })
	.validator(valibot(v.object({ workspace: slug, id: id, patch: webhookPatch })))
	.handler(async ({ data }): Promise<WebhookOutcome<Webhook>> => {
		const { access: found, enabled } = await access(data.workspace);
		if (!found) return notMember;
		if (!enabled) return disabled;
		return found.stub.updateWebhook(found.member, found.link, data.id, data.patch);
	});

export const deleteWebhook = createServerFn({ method: "POST" })
	.validator(webhookTarget)
	.handler(async ({ data }): Promise<WebhookOutcome<null>> => {
		const { access: found } = await access(data.workspace);
		if (!found) return notMember;
		return found.stub.deleteWebhook(found.member, data.id);
	});

export const rotateWebhookSecret = createServerFn({ method: "POST" })
	.validator(webhookTarget)
	.handler(async ({ data }): Promise<WebhookOutcome<string>> => {
		const { access: found, enabled } = await access(data.workspace);
		if (!found) return notMember;
		if (!enabled) return disabled;
		return found.stub.rotateWebhookSecret(found.member, data.id);
	});

export const testWebhook = createServerFn({ method: "POST" })
	.validator(webhookTarget)
	.handler(async ({ data }): Promise<WebhookOutcome<null>> => {
		const { access: found, enabled } = await access(data.workspace);
		if (!found) return notMember;
		if (!enabled) return disabled;
		const { sendTestDelivery } = await import("#/server/webhooks");
		return sendTestDelivery(found, data.id);
	});
