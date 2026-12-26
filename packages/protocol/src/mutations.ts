import type * as v from "valibot";
import type { mutationSchema } from "./valibot/mutations";

/**
 * What a mutation may carry: the schemas are Valibot's, in `./valibot/mutations`, where each
 * field's contract is written. The names here are the ones clients and the server already read.
 */
export {
	calendarDate,
	commentRouting,
	commentRoutingFields,
	estimate,
	mutationSchema,
	ruleAction as ruleActionSchema,
	ruleCondition as ruleConditionSchema,
	ruleTrigger as ruleTriggerSchema,
	statusKey,
} from "./valibot/mutations";

export const MAX_COMMENT_BODY_LENGTH = 100_000;
/** How a named recipient decided a request. A plain ack answers without deciding. */
export const REQUEST_OUTCOMES = ["approved", "declined", "blocked"] as const;
export type RequestOutcome = (typeof REQUEST_OUTCOMES)[number];
/** The request types an outcome may answer; a status or design note has nothing to decide. */
export const DECIDABLE_REQUEST_TYPES = ["question", "decision", "review-request"] as const;
/** Inbox items one `inbox.update` changes at most, as when marking everything read. */
export const MAX_INBOX_BATCH = 500;

/**
 * A routing as parsed: what `commentRouting` gives, with its defaults filled in. Written out, as
 * Zod inferred it from its transform; Valibot's inference would carry the index signature of the
 * object that reads unknown keys to refuse them. Only the server can mark an attempted answer as
 * unauthorized (`rejected_ack_of`).
 */
export interface CommentRouting {
	type: "question" | "decision" | "ack" | "status" | "design" | "review-request";
	waiting_on: string[];
	requires_reply: boolean;
	due_at?: string;
	supersedes?: string;
	ack_of?: string;
	outcome?: RequestOutcome;
	rejected_ack_of?: string;
}
export type Mutation = v.InferOutput<typeof mutationSchema>;
/** What a client may send: defaults are filled in by the parse. */
export type MutationInput = v.InferInput<typeof mutationSchema>;
export type MutationName = Mutation["name"];
export type MutationArgs<N extends MutationName> = Extract<Mutation, { name: N }>["args"];
