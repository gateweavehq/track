import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

/** A comment that asks a member for an answer nobody has given yet. */
export interface WaitingRequest {
	commentId: string;
	/** The key of the issue it is on, to link to when the comment is not in this copy. */
	key: string;
	/** When the answer is due, as an ISO time, or null. */
	dueAt: string | null;
}

export interface WaitingRequests {
	requests: WaitingRequest[];
	/** Whether more requests wait than this answer holds. */
	more: boolean;
}

const LIMIT = 50;

/**
 * The requests that wait for the signed-in member's answer, the ones due first at the top. Null
 * for non-members. It names comments and issues only: their text is in the member's own replica.
 */
export const getWaitingRequests = createServerFn({ method: "GET" })
	.validator(z.object({ workspace: z.string().min(1) }))
	.handler(async ({ data }): Promise<WaitingRequests | null> => {
		const { webhookAccess } = await import("#/server/webhooks");
		const found = await webhookAccess(data.workspace, getRequest());
		if (!found) return null;
		const page = await found.stub.waiting(found.member.id, LIMIT);
		if (!page) return null;
		return {
			requests: page.items.map((item) => ({
				commentId: item.commentId,
				key: item.key,
				dueAt: item.due_at,
			})),
			more: page.nextCursor !== null,
		};
	});
