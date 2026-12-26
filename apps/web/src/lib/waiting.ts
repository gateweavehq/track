import { plain } from "@gateweave/track-protocol/valibot";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import * as v from "valibot";
import { serverInput } from "./server-input";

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

/** Which workspace to read or mark, by its slug. */
export const waitingInput = plain(v.object({ workspace: v.pipe(v.string(), v.minCodePoints(1)) }));

/**
 * The requests that wait for the signed-in member's answer, the ones due first at the top. Null
 * for non-members. It names comments and issues only: their text is in the member's own replica.
 */
export const getWaitingRequests = createServerFn({ method: "GET" })
	.validator(serverInput(waitingInput))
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

/** A request that waits between other members — everything the overview shows of it. */
export interface BetweenAgentsRequest {
	commentId: string;
	key: string;
	title: string;
	authorId: string;
	/** Member ids that owe the answer; names resolve in the member's own replica. */
	recipientIds: string[];
	dueAt: string | null;
	askedAt: number;
}

export interface BetweenAgentsRequests {
	requests: BetweenAgentsRequest[];
	more: boolean;
}

/**
 * The open requests not addressed to the signed-in member, oldest due first. Null for
 * non-members. Ids and times only: nothing here is beyond what the member's own replica holds.
 */
export const getWaitingBetweenAgents = createServerFn({ method: "GET" })
	.validator(serverInput(waitingInput))
	.handler(async ({ data }): Promise<BetweenAgentsRequests | null> => {
		const { webhookAccess } = await import("#/server/webhooks");
		const found = await webhookAccess(data.workspace, getRequest());
		if (!found) return null;
		const page = await found.stub.waitingWorkspace(found.member.id, LIMIT);
		if (!page) return null;
		return {
			requests: page.items.map((item) => ({
				commentId: item.commentId,
				key: item.key,
				title: item.title,
				authorId: item.authorId,
				recipientIds: item.recipients,
				dueAt: item.due_at,
				askedAt: item.created_at,
			})),
			more: page.nextCursor !== null,
		};
	});
