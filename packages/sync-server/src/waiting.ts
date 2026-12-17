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
