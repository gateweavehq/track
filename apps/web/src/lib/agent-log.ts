import type { Comment, Member } from "@gateweave/track-protocol";

/**
 * A first line such as `[Codex → Claude Orchestrator Local, cc Product] question · TRK-1 · …`:
 * how the agents' seats address each other. They write through a person's connection, so the
 * author alone does not tell their comments from that person's own.
 */
const SEAT_HEADER = /^\[[^\]\n]*→[^\]\n]*\]\s*([a-z][a-z-]*)?/;

/** What a person may have to act on stays in sight even when an agent wrote it. */
const FOR_PEOPLE = new Set(["decision", "question", "review-request"]);

/**
 * Whether a comment belongs in a card's closed "Agent log" rather than among its comments: one an
 * agent member wrote, or one that starts with a seat header, unless it is a decision, a question
 * or a review request. Everything else, and so every comment a person writes in the app, stays
 * in sight: when in doubt, a comment is shown.
 */
export function inAgentLog(
	comment: Pick<Comment, "body">,
	author: Pick<Member, "role"> | undefined,
) {
	const header = SEAT_HEADER.exec(comment.body.trimStart());
	if (header) return !FOR_PEOPLE.has(header[1] ?? "");
	return author?.role === "agent";
}
