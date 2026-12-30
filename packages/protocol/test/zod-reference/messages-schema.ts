// Frozen copy of src/messages-schema.ts as it was before the move to Valibot (AGT-391), kept only so
// valibot-parity.test.ts can hold the Valibot schemas to what these answered. Do not import it
// from src.

import { z } from "zod";
import { ARCHIVE_PAGE_SIZE } from "../../src/messages";
import { MAX_RULE_ACTIONS, MAX_RULE_CONDITIONS, RULE_TRIGGER_FIELDS } from "../../src/rules";
import { ruleActionSchema, ruleConditionSchema, ruleTriggerSchema } from "./mutations";

// Client -> server

export const helloMessage = z.object({
	type: z.literal("hello"),
	protocol: z.number().int(),
	/** Stable id for this client instance (one per tab/device), used to order its own writes. */
	clientId: z.string().min(1).max(64),
	/** Highest workspace version the client has applied. 0 means "nothing yet". */
	since: z.number().int().nonnegative(),
});

/**
 * Envelope for a mutation. The mutation body is validated separately so an invalid body can be
 * rejected by id instead of tearing down the connection.
 */
export const mutateEnvelope = z.object({
	type: z.literal("mutate"),
	/** Client-generated, globally unique. Resending the same id is safe and returns the original result. */
	id: z.string().min(1).max(64),
	mutation: z.unknown(),
});

export const clientMessage = z.discriminatedUnion("type", [helloMessage, mutateEnvelope]);

export type HelloMessage = z.infer<typeof helloMessage>;

// Reads over HTTP, beside the snapshot (see messages.ts).

/** What `GET /api/sync/:slug/issues/:issueId` takes: one live issue's id. */
export const issueDetailsRequest = z.object({ issueId: z.string().min(1).max(64) });

/**
 * What `GET /api/sync/:slug/archive` takes without asking for pages: every team's archived issues,
 * or one team's (`?team=`), all in one answer (`ArchivedIssues`). This is how v0.21.0 asks, and
 * browsers can stay on that build after a deploy, since the protocol version did not change. It
 * stays for them until a later `PROTOCOL_VERSION` bump; newer clients ask for pages.
 */
export const archivedIssuesRequest = z.object({ teamId: z.string().min(1).max(64).nullable() });

/**
 * What `GET /api/sync/:slug/archive?page=1` takes: the same, a page at a time
 * (`ArchivedIssuesPage`). `after` (`?after=`, which also asks for pages) is the `next` of the page
 * before; leave it out for the first. `limit` makes pages smaller than `ARCHIVE_PAGE_SIZE`, for
 * tests.
 */
export const archivedIssuesPageRequest = archivedIssuesRequest.extend({
	after: z.string().min(1).max(64).nullable().default(null),
	limit: z.number().int().min(1).max(ARCHIVE_PAGE_SIZE).default(ARCHIVE_PAGE_SIZE),
});

/**
 * What a read-only rule preview takes. `changedFields` says which issue fields the imagined
 * update changed; `actorId` says who acted when a condition or comment template needs them.
 */
export const rulePreviewRequest = z.object({
	issueId: z.string().min(1).max(64),
	trigger: ruleTriggerSchema,
	conditions: z.array(ruleConditionSchema).max(MAX_RULE_CONDITIONS),
	actions: z.array(ruleActionSchema).min(1).max(MAX_RULE_ACTIONS),
	changedFields: z.array(z.enum(RULE_TRIGGER_FIELDS)).max(RULE_TRIGGER_FIELDS.length),
	actorId: z.string().min(1).max(64).nullable(),
});

export type RulePreviewRequest = z.infer<typeof rulePreviewRequest>;

export type IssueDetailsRequest = z.infer<typeof issueDetailsRequest>;
export type ArchivedIssuesRequest = z.infer<typeof archivedIssuesRequest>;
export type ArchivedIssuesPageRequest = z.input<typeof archivedIssuesPageRequest>;

/**
 * What a client checks an `ArchivedIssuesPage` against before it reads it, or asks for the page
 * after: the lists, the fields that place each row, and a `next` that is there, an id or null.
 * The server built the rows from its own entities, so their other fields are taken as sent.
 */
export const archivedIssuesPage = z.object({
	issues: z.array(
		z.looseObject({
			id: z.string().min(1),
			teamId: z.string().min(1),
			number: z.number(),
			archivedAt: z.number().nullable(),
		}),
	),
	comments: z.array(z.looseObject({ id: z.string().min(1), issueId: z.string().min(1) })),
	activities: z.array(z.looseObject({ id: z.string().min(1), issueId: z.string().min(1) })),
	next: z.string().min(1).max(64).nullable(),
});
