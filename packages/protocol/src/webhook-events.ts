// Plain values only: the browser reads these, and the schemas live in webhooks.ts, so a page that
// needs no schema loads no Zod.

/** What a webhook can subscribe to. */
export const WEBHOOK_EVENTS = [
	"issue.created",
	"issue.updated",
	"issue.deleted",
	"comment.created",
	"comment.updated",
	"comment.deleted",
	"proposal.created",
	"proposal.updated",
	"proposal.accepted",
	"proposal.dismissed",
	"relation.created",
	"relation.deleted",
	"project_update.created",
	"project_update.updated",
	"project_update.deleted",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number];
