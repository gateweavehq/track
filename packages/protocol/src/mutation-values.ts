// Plain values only: the browser reads these, and the schemas live in mutations.ts, so a page that
// needs no schema loads none.

import type { CommentRouting } from "./mutations";

type CommentRoutingInput = Omit<CommentRouting, "rejected_ack_of">;

export const MAX_BATCH_UNDO_ACTIVITIES = 20;

/** Explicit defaults are equivalent to an ordinary comment, including on retries. */
export function effectiveCommentRouting(value: CommentRoutingInput | undefined) {
	if (
		value &&
		value.type === "status" &&
		value.waiting_on.length === 0 &&
		!value.requires_reply &&
		!value.due_at &&
		!value.ack_of &&
		!value.supersedes
	)
		return undefined;
	return value;
}
