import type { CommentRouting, RequestOutcome } from "@gateweave/track-protocol";
import { and, asc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { commentBodyHash } from "./comment-hash";
import { activities, comments, issues, teams } from "./db/schema";
import { isOneOf } from "./queries";
import { activeMember, type Db } from "./state";

// A deleted answer or replacement still resolves its target. The workspace owns
// the whole table, so references can cross issues but never workspace boundaries.
const unresolved = sql`${comments.id} NOT IN (
 SELECT json_extract(routing, '$.ack_of') FROM comments WHERE routing IS NOT NULL AND json_extract(routing, '$.ack_of') IS NOT NULL
 UNION ALL
 SELECT json_extract(routing, '$.supersedes') FROM comments WHERE routing IS NOT NULL AND json_extract(routing, '$.supersedes') IS NOT NULL
)`;

/** Where a request stands, derived from the comment that closed it; never stored. */
export type RequestState = "asked" | "answered" | "superseded" | RequestOutcome;

export interface RequestDecision {
	state: RequestState;
	/** When the request's text last changed, from its edit history; null if it never did. */
	requestEditedAt: number | null;
	/** The comment that closed the request: an answer, or its author's replacement. */
	closedBy?: {
		id: string;
		authorId: string;
		createdAt: number;
		updatedAt: number;
		body: string;
		/** When this answer's text last changed, from its edit history; null if it never did. */
		editedAt: number | null;
	};
}

/**
 * The first comment that answered or replaced each request decides its state. Only answers the
 * server accepted carry `ack_of`, so an attempt from someone outside `waiting_on` never counts.
 * A deleted answer still closed the request, as in `unresolved`, so it still decides it.
 * Closers may sit on any issue, so this reads the workspace's routed comments, once for all the
 * requests: the ids travel as one JSON parameter, which keeps under the binding limit.
 */
export function requestDecisions(db: Db, ids: readonly string[]): Map<string, RequestDecision> {
	const decisions = new Map<string, RequestDecision>(
		ids.map((id) => [id, { state: "asked", requestEditedAt: null }]),
	);
	if (ids.length === 0) return decisions;
	const wanted = JSON.stringify(ids);
	const closers = db
		.select({
			id: comments.id,
			authorId: comments.authorId,
			createdAt: comments.createdAt,
			updatedAt: comments.updatedAt,
			body: comments.body,
			routing: comments.routing,
		})
		.from(comments)
		.where(
			and(
				isNotNull(comments.routing),
				or(
					sql`json_extract(${comments.routing}, '$.ack_of') IN (SELECT value FROM json_each(${wanted}))`,
					sql`json_extract(${comments.routing}, '$.supersedes') IN (SELECT value FROM json_each(${wanted}))`,
				),
			),
		)
		.orderBy(asc(comments.createdAt), asc(comments.id))
		.all();
	const decided = new Map<string, (typeof closers)[number]>();
	for (const closer of closers) {
		const target = closer.routing?.ack_of ?? closer.routing?.supersedes;
		if (target && !decided.has(target)) decided.set(target, closer);
	}
	const edited = lastEdits(db, [...ids, ...[...decided.values()].map((closer) => closer.id)]);
	for (const id of ids) {
		const requestEditedAt = edited.get(id) ?? null;
		const closer = decided.get(id);
		if (!closer?.routing) {
			decisions.set(id, { state: "asked", requestEditedAt });
			continue;
		}
		const { routing, ...closedBy } = closer;
		const state = routing.supersedes ? "superseded" : (routing.outcome ?? "answered");
		decisions.set(id, {
			state,
			requestEditedAt,
			closedBy: { ...closedBy, editedAt: edited.get(closedBy.id) ?? null },
		});
	}
	return decisions;
}

/**
 * When each comment's text last changed. Only `comment.update` writes a comment entry to issue
 * history, and edits merged into one entry move its `updatedAt`, so this sees real edits alone:
 * an imported comment, whose `createdAt` is historical and `updatedAt` the day it was written,
 * and a deleted one, whose `updatedAt` moves on deletion, read as never edited.
 */
function lastEdits(db: Db, ids: readonly string[]): Map<string, number> {
	if (ids.length === 0) return new Map();
	const commentId = sql<string>`json_extract(${activities.change}, '$.commentId')`;
	const rows = db
		.select({ commentId, at: sql<number>`max(${activities.updatedAt})` })
		.from(activities)
		.where(
			and(
				sql`json_extract(${activities.change}, '$.type') = 'comment'`,
				sql`${commentId} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
			),
		)
		.groupBy(commentId)
		.all();
	return new Map(rows.map((row) => [row.commentId, row.at]));
}

export function isOpenRequest(db: Db, id: string) {
	return !!db
		.select({ id: comments.id })
		.from(comments)
		.where(and(eq(comments.id, id), unresolved))
		.get();
}

export interface WaitingPage {
	items: Array<{
		key: string;
		commentId: string;
		authorId: string;
		type: CommentRouting["type"];
		due_at: string | null;
		body_hash: string;
	}>;
	nextCursor: string | null;
}

/** Membership is checked at the gateway. Resolve the whole workspace before limiting.
 * Only materialize the bodies on this page and never include them in the result. */
export async function waitingPage(
	db: Db,
	recipient: string,
	limit: number,
	after?: string,
	teamIds?: readonly string[],
): Promise<WaitingPage | null> {
	if (!activeMember(db, recipient)) return null;
	const due = sql<string>`coalesce(json_extract(${comments.routing}, '$.due_at'), 'Z')`;
	const visible = and(
		isNotNull(comments.routing),
		isNull(comments.deletedAt),
		isNull(issues.deletedAt),
		sql`json_extract(${comments.routing}, '$.requires_reply') = 1`,
		sql`exists (select 1 from json_each(${comments.routing}, '$.waiting_on') as recipient where recipient.value = ${recipient})`,
		unresolved,
		teamIds && isOneOf(issues.teamId, teamIds),
	);
	const position =
		after === undefined
			? undefined
			: db
					.select({ due, at: comments.createdAt })
					.from(comments)
					.innerJoin(issues, eq(issues.id, comments.issueId))
					.where(and(visible, eq(comments.id, after)))
					.get();
	if (after !== undefined && !position) return null;
	const rows = db
		.select({
			id: comments.id,
			authorId: comments.authorId,
			body: comments.body,
			routing: comments.routing,
			team: teams.key,
			number: issues.number,
		})
		.from(comments)
		.innerJoin(issues, eq(issues.id, comments.issueId))
		.innerJoin(teams, eq(teams.id, issues.teamId))
		.where(
			and(
				visible,
				position
					? sql`(${due},${comments.createdAt},${comments.id}) > (${position.due},${position.at},${after})`
					: undefined,
			),
		)
		.orderBy(asc(due), asc(comments.createdAt), asc(comments.id))
		.limit(limit + 1)
		.all();
	const items = await Promise.all(
		rows.slice(0, limit).map(async (row) => ({
			key: `${row.team}-${row.number}`,
			commentId: row.id,
			authorId: row.authorId,
			type: row.routing?.type ?? ("status" as const),
			due_at: row.routing?.due_at ?? null,
			body_hash: await commentBodyHash(row.body),
		})),
	);
	return { items, nextCursor: rows.length > limit ? (items.at(-1)?.commentId ?? null) : null };
}

export interface WorkspaceWaitingPage {
	items: Array<{
		key: string;
		title: string;
		commentId: string;
		authorId: string;
		/** Who owes the answer, as member ids; the page resolves their names in its own replica. */
		recipients: string[];
		type: CommentRouting["type"];
		due_at: string | null;
		created_at: number;
	}>;
	nextCursor: string | null;
}

/**
 * Every open request in the workspace that is not addressed to the viewer, oldest due first, so
 * the overview can show what agents wait on from each other. Track has no per-issue read scope:
 * any member's replica holds every issue and comment, so membership at the gateway is the whole
 * read boundary and nothing here names more than ids. No bodies are read at all.
 */
export function workspaceWaitingPage(
	db: Db,
	viewer: string,
	limit: number,
	after?: string,
): WorkspaceWaitingPage | null {
	if (!activeMember(db, viewer)) return null;
	const due = sql<string>`coalesce(json_extract(${comments.routing}, '$.due_at'), 'Z')`;
	const visible = and(
		isNotNull(comments.routing),
		isNull(comments.deletedAt),
		isNull(issues.deletedAt),
		sql`json_extract(${comments.routing}, '$.requires_reply') = 1`,
		sql`not exists (select 1 from json_each(${comments.routing}, '$.waiting_on') as recipient where recipient.value = ${viewer})`,
		unresolved,
	);
	const position =
		after === undefined
			? undefined
			: db
					.select({ due, at: comments.createdAt })
					.from(comments)
					.innerJoin(issues, eq(issues.id, comments.issueId))
					.where(and(visible, eq(comments.id, after)))
					.get();
	if (after !== undefined && !position) return null;
	const rows = db
		.select({
			id: comments.id,
			authorId: comments.authorId,
			routing: comments.routing,
			createdAt: comments.createdAt,
			title: issues.title,
			team: teams.key,
			number: issues.number,
		})
		.from(comments)
		.innerJoin(issues, eq(issues.id, comments.issueId))
		.innerJoin(teams, eq(teams.id, issues.teamId))
		.where(
			and(
				visible,
				position
					? sql`(${due},${comments.createdAt},${comments.id}) > (${position.due},${position.at},${after})`
					: undefined,
			),
		)
		.orderBy(asc(due), asc(comments.createdAt), asc(comments.id))
		.limit(limit + 1)
		.all();
	const items = rows.slice(0, limit).map((row) => ({
		key: `${row.team}-${row.number}`,
		title: row.title,
		commentId: row.id,
		authorId: row.authorId,
		recipients: row.routing?.waiting_on ?? [],
		type: row.routing?.type ?? ("status" as const),
		due_at: row.routing?.due_at ?? null,
		created_at: row.createdAt,
	}));
	return { items, nextCursor: rows.length > limit ? (items.at(-1)?.commentId ?? null) : null };
}
