import { mentionedIds } from "@gateweave/track-protocol";
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import { comments, issues, oplog, proposals, teams } from "./db/schema";
import { currentVersion, oplogFloor } from "./log";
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
				mentions: string[];
		  }
	);

export interface ChangePage {
	cursor: number;
	reset: boolean;
	hasMore: boolean;
	changes: Change[];
}

async function hash(body: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A wake-up feed, not an audit log. Never replay a superseded or removed body.
 * Read current rows synchronously before awaiting any hashes so the page has one head. */
export async function changePage(
	db: Db,
	since: number | undefined,
	limit: number,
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
				inArray(oplog.entity, ["issue", "comment", "proposal"]),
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
			changes.push(
				hash(comment.body).then(
					(bodyHash): Change => ({
						...base,
						kind: "comment",
						commentId: comment.id,
						edited: comment.updatedAt > comment.createdAt,
						header,
						bodyHash,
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
