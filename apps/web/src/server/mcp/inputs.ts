import { isWellFormedText, MALFORMED_TEXT, REQUEST_OUTCOMES } from "@gateweave/track-protocol";
import { z } from "zod";

// What the MCP tools take, in Zod: the MCP SDK reads a tool's input as Zod and writes its JSON
// Schema from it, descriptions included, so these stay Zod when the protocol moved to Valibot
// (AGT-391). Each copies the protocol's schema of the same name as it was in Zod; the protocol
// parses again whatever a tool sends on, so a drift here can refuse sooner but never let more in.

const userText = z.string().refine(isWellFormedText, MALFORMED_TEXT);
const id = z.string().min(1).max(64);

/** A date like 2026-03-31 that exists, as `calendarDate` in the protocol. */
export const calendarDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "A date like 2026-03-31")
	.refine((value) => {
		const date = new Date(`${value}T00:00:00Z`);
		return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
	}, "Not a real calendar date");

/** Points, as `estimate` in the protocol. 0 is a valid size, for work too small to count. */
export const estimate = z.number().int().min(0).max(1000);

/** A waiting recipient as written: the member's id, email or exact name. */
const waitingRecipient = userText.trim().min(1).max(254);

/** A comment's routing fields, as `commentRoutingFields` in the protocol. */
export const commentRoutingFields = z.strictObject({
	type: z.enum(["question", "decision", "ack", "status", "design", "review-request"]).optional(),
	waiting_on: z.array(waitingRecipient).max(100).optional(),
	requires_reply: z.boolean().optional(),
	due_at: z.iso.datetime({ offset: true }).optional(),
	supersedes: id.optional(),
	ack_of: id.optional(),
	outcome: z
		.enum(REQUEST_OUTCOMES)
		.optional()
		.describe(
			"With ack_of: your answer to a question, decision or review request: approved, declined or blocked.",
		),
});
