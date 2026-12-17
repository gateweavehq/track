import { commentBodyHash } from "./comment-hash";

/** Resolution fields on a validated comment. Transport receipts have no answer reference. */
interface WaitingComment {
	id: string;
	issueId: string;
	requiresReply: boolean;
	waitingOn: readonly string[];
	ackOf?: string | null;
	supersedes?: string | null;
}

/**
 * Resolve references before filtering by recipient. An answer closes a question for
 * everyone, even when the answer itself has no recipients. Edits keep the comment ID.
 * Input order need not match creation order and determines the order of the result.
 */
export function waitingFor<T extends WaitingComment>(
	comments: readonly T[],
	recipient: string,
): T[] {
	const closed = new Map<string, Set<string>>();
	for (const comment of comments) {
		for (const target of [comment.ackOf, comment.supersedes]) {
			if (!target || target === comment.id) continue;
			let ids = closed.get(comment.issueId);
			if (!ids) {
				ids = new Set();
				closed.set(comment.issueId, ids);
			}
			ids.add(target);
		}
	}
	return comments.filter(
		(comment) =>
			comment.requiresReply &&
			comment.waitingOn.includes(recipient) &&
			!closed.get(comment.issueId)?.has(comment.id),
	);
}

/**
 * Start from validated rows for the full thread, including answers and replacements.
 * Slice after resolution so an answer outside the requested window still closes its question.
 * Hash only returned bodies. Never forward the original rows or a client-supplied digest.
 */
export async function waitingSummaries(
	comments: readonly (WaitingComment & { body: string })[],
	recipient: string,
	limit: number,
	after?: string,
) {
	if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Invalid waiting limit");
	const open = waitingFor(comments, recipient);
	// A resolved or invisible cursor must restart the read rather than skip pending work.
	const offset = after === undefined ? 0 : open.findIndex((comment) => comment.id === after) + 1;
	if (after !== undefined && offset === 0) throw new RangeError("Restart the waiting query");
	const items = await Promise.all(
		open.slice(offset, offset + limit).map(async (comment) => ({
			issueId: comment.issueId,
			commentId: comment.id,
			bodyHash: await commentBodyHash(comment.body),
		})),
	);
	return { items, hasMore: open.length > offset + items.length };
}
