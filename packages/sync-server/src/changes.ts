import { type CommentRouting, mentionedIds } from "@gateweave/track-protocol";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { commentBodyHash } from "./comment-hash";
import { comments, issues, members, oplog, proposals, teams } from "./db/schema";
import { currentVersion, oplogFloor } from "./log";
import { isOneOf } from "./queries";
import type { Db } from "./state";

interface Revision {
	version: number;
	actorId: string | null;
	issueId: string;
	key: string;
	dueDate: string | null;
}

type Change = Revision &
	(
		| { kind: "refresh"; commentId?: string }
		| { kind: "issue"; status: string; assigneeId: string | null; mentions: string[] }
		| { kind: "proposal"; proposalId: string; status: string }
		| {
				kind: "comment";
				commentId: string;
				edited: boolean;
				header: string | null;
				bodyHash: string;
				routing?: CommentRouting;
				headerConflict?: boolean;
				mentions: string[];
		  }
	);

export interface ChangePage {
	cursor: number;
	reset: boolean;
	hasMore: boolean;
	changes: Change[];
}

/** A wake-up feed, not an audit log. Never replay a superseded or removed body.
 * Read current rows synchronously before awaiting any hashes so the page has one head. */
export async function changePage(
	db: Db,
	since: number | undefined,
	limit: number,
	teamIds?: readonly string[],
): Promise<ChangePage> {
	const head = currentVersion(db);
	const reset = { cursor: head, reset: true, hasMore: false, changes: [] };
	if (since === undefined || since < oplogFloor(db) || since > head) return reset;
	const rows = db
		.select({
			version: oplog.version,
			actorId: oplog.actorId,
			entity: oplog.entity,
			id: oplog.entityId,
			op: oplog.op,
		})
		.from(oplog)
		.where(
			and(
				gt(oplog.version, since),
				isNull(oplog.audience),
				isNull(oplog.quiet),
				inArray(oplog.entity, ["issue", "comment", "proposal"]),
				teamIds && notOfOtherTeams(teamIds),
			),
		)
		.orderBy(asc(oplog.version))
		.limit(limit + 1)
		.all();
	const hasMore = rows.length > limit;
	if (hasMore) rows.pop();
	// No further visible row means even a private-only suffix has been consumed.
	const cursor = hasMore ? (rows.at(-1)?.version ?? since) : head;
	if (!rows.length) return { cursor, hasMore, reset: false, changes: [] };
	const ids = (entity: string) => rows.filter((row) => row.entity === entity).map((row) => row.id);
	const commentRows = new Map(
		db
			.select({
				id: comments.id,
				issueId: comments.issueId,
				body: comments.body,
				routing: comments.routing,
				createdAt: comments.createdAt,
				updatedAt: comments.updatedAt,
				deletedAt: comments.deletedAt,
			})
			.from(comments)
			.where(inArray(comments.id, ids("comment")))
			.all()
			.map((row) => [row.id, row]),
	);
	const proposalRows = new Map(
		db
			.select({ id: proposals.id, issueId: proposals.issueId, status: proposals.status })
			.from(proposals)
			.where(inArray(proposals.id, ids("proposal")))
			.all()
			.map((row) => [row.id, row]),
	);
	const issueIds = [
		...ids("issue"),
		...Array.from(commentRows.values(), (row) => row.issueId),
		...Array.from(proposalRows.values(), (row) => row.issueId),
	];
	const issueRows = new Map(
		db
			.select({
				id: issues.id,
				team: teams.key,
				number: issues.number,
				status: issues.status,
				assigneeId: issues.assigneeId,
				dueDate: issues.dueDate,
				description: issues.description,
				archivedAt: issues.archivedAt,
				deletedAt: issues.deletedAt,
			})
			.from(issues)
			.innerJoin(teams, eq(teams.id, issues.teamId))
			.where(inArray(issues.id, issueIds))
			.all()
			.map((row) => [row.id, row]),
	);
	const names = new Map<string, string>();
	const recipientIds = [
		...new Set(Array.from(commentRows.values()).flatMap((c) => c.routing?.waiting_on ?? [])),
	];
	for (let i = 0; i < recipientIds.length; i += 100) {
		for (const m of db
			.select({ id: members.userId, name: members.name })
			.from(members)
			.where(inArray(members.userId, recipientIds.slice(i, i + 100)))
			.all()) {
			names.set(m.id, m.name);
		}
	}
	const shown = teamIds && routingIdsOfTeams(db, Array.from(commentRows.values()), teamIds);
	const changes: Promise<Change>[] = [];
	for (const row of rows) {
		const comment = row.entity === "comment" ? commentRows.get(row.id) : undefined;
		const proposal = row.entity === "proposal" ? proposalRows.get(row.id) : undefined;
		const issueId = row.entity === "issue" ? row.id : (comment?.issueId ?? proposal?.issueId);
		const issue = issueId && issueRows.get(issueId);
		// A purged child cannot be mapped safely. Never advance silently in that case.
		if (!issue) return reset;
		const base = {
			version: row.version,
			actorId: row.actorId,
			issueId: issue.id,
			key: `${issue.team}-${issue.number}`,
			dueDate: issue.deletedAt === null ? issue.dueDate : null,
		};
		if (
			row.op === "delete" ||
			issue.deletedAt !== null ||
			issue.archivedAt !== null ||
			(comment && comment.deletedAt !== null)
		) {
			changes.push(
				Promise.resolve({ ...base, kind: "refresh", ...(comment && { commentId: comment.id }) }),
			);
		} else if (comment) {
			const first = comment.body.trimStart().split(/\r?\n/, 1)[0] ?? "";
			const header = /^\[(?:For |[^\]]+ (?:->|\u2192) )[^\]]+\]/i.test(first)
				? first.slice(0, 240)
				: null;
			const routing = comment.routing;
			const conflict = routing && header ? headerConflict(first, routing, names) : false;
			const read = routing && shown ? withOnly(routing, shown) : routing;
			changes.push(
				commentBodyHash(comment.body).then(
					(bodyHash): Change => ({
						...base,
						kind: "comment",
						commentId: comment.id,
						edited: comment.updatedAt > comment.createdAt,
						header,
						bodyHash,
						...(read && { routing: read, headerConflict: conflict }),
						mentions: mentionedIds(comment.body),
					}),
				),
			);
		} else if (proposal) {
			changes.push(
				Promise.resolve({
					...base,
					kind: "proposal",
					proposalId: proposal.id,
					status: proposal.status,
				}),
			);
		} else {
			changes.push(
				Promise.resolve({
					...base,
					kind: "issue",
					status: issue.status,
					assigneeId: issue.assigneeId,
					mentions: mentionedIds(issue.description),
				}),
			);
		}
	}
	return { cursor, hasMore, reset: false, changes: await Promise.all(changes) };
}

/**
 * Leaves out, before the page is cut, every entry known to belong to a team outside the list. An
 * entry whose row is gone stays in, and resets the reader as it does everyone else.
 */
function notOfOtherTeams(teamIds: readonly string[]) {
	const others = sql`select ${issues.id} from ${issues} where not ${isOneOf(issues.teamId, teamIds)}`;
	return sql`not (
		(${oplog.entity} = 'issue' and ${oplog.entityId} in (${others}))
		or (${oplog.entity} = 'comment' and ${oplog.entityId} in (
			select ${comments.id} from ${comments} where ${comments.issueId} in (${others})))
		or (${oplog.entity} = 'proposal' and ${oplog.entityId} in (
			select ${proposals.id} from ${proposals} where ${proposals.issueId} in (${others})))
	)`;
}

/** The fields of a routing that name another comment. */
const COMMENT_REFS = ["ack_of", "supersedes", "rejected_ack_of"] as const;

/** Which of the comments these routings name are on an issue of the teams. */
function routingIdsOfTeams(
	db: Db,
	rows: readonly { routing: CommentRouting | null }[],
	teamIds: readonly string[],
): Set<string> {
	const named = rows.flatMap(({ routing }) =>
		COMMENT_REFS.flatMap((field) => routing?.[field] ?? []),
	);
	return new Set(
		db
			.select({ id: comments.id })
			.from(comments)
			.innerJoin(issues, eq(issues.id, comments.issueId))
			.where(and(isOneOf(comments.id, named), isOneOf(issues.teamId, teamIds)))
			.all()
			.map((row) => row.id),
	);
}

/** The routing without the names of comments that are not in the set. */
function withOnly(routing: CommentRouting, ids: ReadonlySet<string>): CommentRouting {
	const kept = { ...routing };
	for (const field of COMMENT_REFS) {
		const id = kept[field];
		if (id !== undefined && !ids.has(id)) delete kept[field];
	}
	return kept;
}

/** A header is a compatibility hint only. It never grants authority or determines routing. */
function headerConflict(
	line: string,
	routing: CommentRouting,
	names: Map<string, string>,
): boolean {
	const parsed = /^\[(?:For ([^\]]+)|[^\]]+ (?:->|\u2192) ([^\]]+))\]\s*(.*)$/i.exec(line);
	if (!parsed) return false;
	const recipients = (parsed[1] ?? parsed[2] ?? "").split("/").map((s) => s.trim().toLowerCase());
	const text = parsed[3] ?? "";
	const kind = /(?:^|\u00b7)\s*(question|decision|ack|status|design|review-request)\b/i
		.exec(text)?.[1]
		?.toLowerCase();
	const reply = /\breply:\s*(yes|no|by)\b/i.exec(text)?.[1]?.toLowerCase();
	return (
		(kind !== undefined && kind !== routing.type) ||
		(reply !== undefined && (reply !== "no") !== routing.requires_reply) ||
		recipients.length !== routing.waiting_on.length ||
		routing.waiting_on.some(
			(id) =>
				!recipients.includes(id.toLowerCase()) &&
				!recipients.includes(names.get(id)?.toLowerCase() ?? ""),
		)
	);
}
