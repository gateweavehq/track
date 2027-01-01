// Frozen copy of src/mutation-values.ts as it was before the move to Valibot (AGT-391), kept only so
// valibot-parity.test.ts can hold the Valibot schemas to what these answered. Do not import it
// from src.

// Plain values only: the browser reads these, and the schemas live in mutations.ts, so a page that
// needs no schema loads no Zod.

import type { z } from "zod";
import type { commentRouting } from "./mutations";

type CommentRoutingInput = z.infer<typeof commentRouting>;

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
