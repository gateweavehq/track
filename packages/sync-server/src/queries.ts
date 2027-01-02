import {
	type Activity,
	type Comment,
	type CommentRouting,
	type Cycle,
	compareStatuses,
	type InsightIssue,
	type Issue,
	type IssueRelation,
	type IssueStatus,
	type IssueTemplate,
	type Label,
	type Member,
	type Project,
	type ProjectHealth,
	type ProjectUpdate,
	type PullRequest,
	type Team,
	type WorkflowStatus,
} from "@gateweave/track-protocol";
import {
	and,
	asc,
	type Column,
	count,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	max,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import * as schema from "./db/schema";
import {
	commentMatches,
	issueSearch,
	issueSearchDocs,
	matchExpression,
	matches,
	RANK,
	RUN_SCRIPT,
	runTokens,
	withoutRunTokens,
} from "./search";
import {
	type Db,
	isOutboundExcluded,
	outboundExcludedIds,
	toActivity,
	toComment,
	toCycle,
	toIssue,
	toLabel,
	toMember,
	toProject,
	toProjectUpdate,
	toPullRequest,
	toRelation,
	toStatus,
	toTeam,
	toTemplate,
} from "./state";
import { type RequestDecision, requestDecisions } from "./waiting";

// Reads for server-side clients, which ask for a slice of the workspace instead of a replica.

export interface IssueQuery {
	teamId?: string | undefined;
	/** Only issues of these teams, as a reader limited to teams gets. None means no issues. */
	teamIds?: readonly string[] | undefined;
	statuses?: readonly IssueStatus[] | undefined;
	/** A member's id, or null for unassigned issues. */
	assigneeId?: string | null | undefined;
	/** Only issues in this project. */
	projectId?: string | undefined;
	/** Only issues in any of these cycles. */
	cycleIds?: readonly string[] | undefined;
	/** Only the sub-issues of this issue. */
	parentId?: string | undefined;
	/** Only issues with this label. */
	labelId?: string | undefined;
	/** Only archived issues, or only the others. Left out, both. */
	archived?: boolean | undefined;
	/** Only requests in intake, or only the others. Left out, both. */
	intake?: boolean | undefined;
	/**
	 * Words to find in the key, title, description or comments; each must start a word there,
	 * ignoring case and diacritics. Matches come best first. See `search.ts`.
	 */
	text?: string | undefined;
	/** How many matching rows to skip first, for pagination. */
	offset?: number | undefined;
	limit: number;
}

export interface IssuePage {
	issues: Issue[];
	/** The row to start after this page, or null when this is the last. */
	nextOffset: number | null;
}

export const MAX_QUERY_LIMIT = 200;

export interface Directory {
	teams: Team[];
	/** Every team's statuses in its order, removed ones too, as history still names them. */
	statuses: WorkflowStatus[];
	labels: Label[];
	projects: Project[];
	/** Every team's cycles, in order. */
	cycles: Cycle[];
	members: Member[];
	/** Every team's issue templates, by name. */
	templates: IssueTemplate[];
	/** Each project's health, as its latest update says it, by project id. */
	projectHealth: Record<string, ProjectHealth>;
}

export function readDirectory(db: Db): Directory {
	const projectHealth: Record<string, ProjectHealth> = {};
	const updates = db
		.select({ projectId: schema.projectUpdates.projectId, health: schema.projectUpdates.health })
		.from(schema.projectUpdates)
		.where(isNull(schema.projectUpdates.deletedAt))
		.orderBy(asc(schema.projectUpdates.createdAt), asc(schema.projectUpdates.id))
		.all();
	// Oldest first, so the latest of each project is the one left.
	for (const update of updates) projectHealth[update.projectId] = update.health;
	return {
		teams: db.select().from(schema.teams).orderBy(schema.teams.key).all().map(toTeam),
		statuses: db.select().from(schema.statuses).all().map(toStatus).sort(compareStatuses),
		labels: db
			.select()
			.from(schema.labels)
			.where(isNull(schema.labels.deletedAt))
			.orderBy(schema.labels.name)
			.all()
			.map(toLabel),
		projects: db
			.select()
			.from(schema.projects)
			.where(isNull(schema.projects.deletedAt))
			.orderBy(schema.projects.name)
			.all()
			.map(toProject),
		cycles: db
			.select()
			.from(schema.cycles)
			.orderBy(schema.cycles.teamId, schema.cycles.number)
			.all()
			.map(toCycle),
		members: db.select().from(schema.members).orderBy(schema.members.name).all().map(toMember),
		templates: db
			.select()
			.from(schema.templates)
			.orderBy(schema.templates.teamId, schema.templates.name)
			.all()
			.map(toTemplate),
		projectHealth,
	};
}

/** Live issues matching every given filter: best text match first, then most recently updated. */
export function findIssues(db: Db, query: IssueQuery): Issue[] {
	return findIssuePage(db, query).issues;
}

/** One page of `findIssues`, with where the page after starts when there is one. */
export function findIssuePage(db: Db, query: IssueQuery): IssuePage {
	const limit = Math.min(Math.max(Math.trunc(query.limit), 1), MAX_QUERY_LIMIT);
	const offset = Math.max(Math.trunc(query.offset ?? 0), 0);
	const rows = findIssueRows(db, query, limit + 1, offset);
	const excluded = outboundExcludedIds(db);
	return {
		issues: rows.slice(0, limit).map((row) => toIssue(row, excluded.has(row.id))),
		nextOffset: rows.length > limit ? offset + limit : null,
	};
}

/** Whether the column holds one of these values, given as one bound JSON array. */
export function isOneOf(column: Column, values: readonly string[]): SQL {
	return sql`${column} in (select value from json_each(${JSON.stringify([...new Set(values)])}))`;
}

function findIssueRows(
	db: Db,
	query: IssueQuery,
	limit: number,
	offset: number,
): schema.IssueRow[] {
	const filters: SQL[] = [isNull(schema.issues.deletedAt)];
	if (query.teamId !== undefined) filters.push(eq(schema.issues.teamId, query.teamId));
	if (query.teamIds !== undefined) filters.push(isOneOf(schema.issues.teamId, query.teamIds));
	// Each list is one bound value: SQL in a Durable Object takes at most 100, and 100 statuses
	// with 100 cycles, the limit and the offset are more.
	if (query.statuses?.length) filters.push(isOneOf(schema.issues.status, query.statuses));
	if (query.assigneeId === null) filters.push(isNull(schema.issues.assigneeId));
	else if (query.assigneeId !== undefined) {
		filters.push(eq(schema.issues.assigneeId, query.assigneeId));
	}
	if (query.projectId !== undefined) filters.push(eq(schema.issues.projectId, query.projectId));
	if (query.cycleIds !== undefined) {
		filters.push(
			query.cycleIds.length > 0 ? isOneOf(schema.issues.cycleId, query.cycleIds) : sql`0`,
		);
	}
	if (query.parentId !== undefined) filters.push(eq(schema.issues.parentId, query.parentId));
	if (query.archived !== undefined) {
		filters.push(
			query.archived ? isNotNull(schema.issues.archivedAt) : isNull(schema.issues.archivedAt),
		);
	}
	if (query.intake !== undefined) filters.push(eq(schema.issues.intake, query.intake));
	if (query.labelId !== undefined) {
		filters.push(
			sql`exists (select 1 from json_each(${schema.issues.labelIds}) where value = ${query.labelId})`,
		);
	}

	const text = query.text?.trim();
	if (!text) {
		return db
			.select()
			.from(schema.issues)
			.where(and(...filters))
			.orderBy(desc(schema.issues.updatedAt), schema.issues.id)
			.limit(limit)
			.offset(offset)
			.all();
	}

	// Text without a single word, such as "?!", has nothing to match.
	const expression = matchExpression(text);
	if (!expression) return [];

	// A word of Chinese, Japanese, Thai, Burmese or Arabic rarely starts the run the index made of
	// it, and FTS5 knows no inside-match: for these the words are looked for inside the raw text
	// instead. The scan is bounded by the workspace's size — this Durable Object holds only its own
	// workspace — and by the filters above; a token is sought in the title, the description and the
	// comments, and every token must be found. The query's other words, such as a key or a Latin word,
	// are found as in any other search. No bm25 here: most recently updated first.
	const tokens = runTokens(text);
	if (tokens.some((token) => RUN_SCRIPT.test(token))) {
		const inside = tokens.filter((token) => RUN_SCRIPT.test(token));
		const others = withoutRunTokens(text);
		const otherWords = matchExpression(others);
		if (otherWords) {
			const withComments = JSON.stringify([...commentMatches(db, others).keys()]);
			const indexed = db
				.select({ id: issueSearchDocs.issueId })
				.from(issueSearch)
				.innerJoin(issueSearchDocs, eq(issueSearchDocs.id, issueSearch.rowid))
				.where(matches(otherWords));
			filters.push(
				sql`(${inArray(schema.issues.id, indexed)} or ${schema.issues.id} in (select value from json_each(${withComments})))`,
			);
		}
		const holds = inside.map(
			(token) => sql`(
				instr(lower(${schema.issues.title}), lower(${token})) > 0
				or instr(lower(coalesce(${schema.issues.description}, '')), lower(${token})) > 0
				or exists (
					select 1 from ${schema.comments}
					where ${schema.comments.issueId} = ${schema.issues.id}
						and ${schema.comments.deletedAt} is null
						and instr(lower(${schema.comments.body}), lower(${token})) > 0
				)
			)`,
		);
		return db
			.select()
			.from(schema.issues)
			.where(and(...filters, ...holds))
			.orderBy(desc(schema.issues.updatedAt), schema.issues.id)
			.limit(limit)
			.offset(offset)
			.all();
	}

	const found = db
		.select({ issue: schema.issues })
		.from(issueSearch)
		.innerJoin(issueSearchDocs, eq(issueSearchDocs.id, issueSearch.rowid))
		.innerJoin(schema.issues, eq(schema.issues.id, issueSearchDocs.issueId))
		.where(and(matches(expression), ...filters))
		.orderBy(RANK, desc(schema.issues.updatedAt), schema.issues.id)
		.limit(limit)
		.offset(offset)
		.all()
		.map(({ issue }) => issue);
	if (found.length === limit) return found;

	// Then the issues whose comments are indexed apart, past the size an issue's row holds, that
	// match only with their comments' help: almost always none. Their scores come from another
	// table, whose word frequencies differ, so they follow the others rather than mix in. They are
	// one ordered list after the ordinary matches, so the offset's share of that list depends on
	// how many ordinary matches there were in all.
	const matchesByRank = [...commentMatches(db, text)].sort(
		([idA, rankA], [idB, rankB]) => rankA - rankB || idA.localeCompare(idB),
	);
	if (matchesByRank.length === 0) return found;
	let toSkip = 0;
	if (offset > 0 && found.length === 0) {
		const ordinary = db
			.select({ n: count() })
			.from(issueSearch)
			.innerJoin(issueSearchDocs, eq(issueSearchDocs.id, issueSearch.rowid))
			.innerJoin(schema.issues, eq(schema.issues.id, issueSearchDocs.issueId))
			.where(and(matches(expression), ...filters))
			.get();
		toSkip = Math.max(0, offset - (ordinary?.n ?? 0));
	}
	for (const [id] of matchesByRank) {
		const issue = db
			.select()
			.from(schema.issues)
			.where(and(eq(schema.issues.id, id), ...filters))
			.get();
		if (!issue) continue;
		if (toSkip > 0) {
			toSkip -= 1;
			continue;
		}
		found.push(issue);
		if (found.length === limit) break;
	}
	return found;
}

/**
 * The id of a request still waiting in a team's intake with this title, ignoring ASCII case and
 * the title's outer spaces; the oldest if there are several. Every waiting request is looked at,
 * however many there are: the index on team and number narrows the rows to the team's.
 */
export function findWaitingRequestByTitle(
	db: Db,
	teamId: string,
	title: string,
): string | undefined {
	return db
		.select({ id: schema.issues.id })
		.from(schema.issues)
		.where(
			and(
				eq(schema.issues.teamId, teamId),
				eq(schema.issues.intake, true),
				isNull(schema.issues.archivedAt),
				isNull(schema.issues.deletedAt),
				sql`trim(${schema.issues.title}) = ${title.trim()} collate nocase`,
			),
		)
		.orderBy(asc(schema.issues.createdAt), schema.issues.id)
		.limit(1)
		.get()?.id;
}

export function findIssueById(db: Db, id: string): Issue | undefined {
	const row = findIssueRowById(db, id);
	return row && toIssue(row, isOutboundExcluded(db, row.id));
}

export function findIssueRowById(db: Db, id: string): schema.IssueRow | undefined {
	return db
		.select()
		.from(schema.issues)
		.where(and(eq(schema.issues.id, id), isNull(schema.issues.deletedAt)))
		.get();
}

/** Check current links in one workspace snapshot before reading the bucket. */
export function canReadAttachment(
	db: Db,
	issueId: string,
	path: string,
	teamIds?: readonly string[],
): boolean {
	const { issues, comments } = schema;
	const target = "](" + path + ")";
	const video = "](" + path + ' "video/';
	const linked = sql`(instr(${issues.description}, ${target}) > 0 or instr(${issues.description}, ${video}) > 0 or exists (
		select 1 from ${comments} where ${comments.issueId} = ${issues.id}
		and ${comments.deletedAt} is null and (instr(${comments.body}, ${target}) > 0 or instr(${comments.body}, ${video}) > 0)
	))`;
	const hasLink = (scope: SQL, reference: SQL) =>
		!!db
			.select({ id: issues.id })
			.from(issues)
			.where(and(isNull(issues.deletedAt), scope, reference))
			.limit(1)
			.get();
	if (!hasLink(and(eq(issues.id, issueId), teamIds && isOneOf(issues.teamId, teamIds))!, linked))
		return false;
	// Attachments have no team column. A copied link cannot override a private reference.
	if (!teamIds) return true;
	// Only the canonical Markdown above can grant access. For denial, match the file UUID
	// independently of the link style, host, title or filename encoding.
	const fileId = path.split("/")[4];
	if (!fileId) return false;
	const mentionsFile = sql`(instr(${issues.description},${fileId}) > 0 or exists (
		select 1 from ${comments} where ${comments.issueId} = ${issues.id}
		and ${comments.deletedAt} is null and instr(${comments.body},${fileId}) > 0
	))`;
	return !hasLink(sql`not (${isOneOf(issues.teamId, teamIds)})`, mentionsFile);
}

/** A live issue by its human-readable key, such as `ENG` and 42 for `ENG-42`. */
export function findIssueByKey(db: Db, teamKey: string, number: number): Issue | undefined {
	const row = findIssueRowByKey(db, teamKey, number);
	return row && toIssue(row, isOutboundExcluded(db, row.id));
}

export function findIssueRowByKey(
	db: Db,
	teamKey: string,
	number: number,
): schema.IssueRow | undefined {
	const row = db
		.select({ issue: schema.issues })
		.from(schema.issues)
		.innerJoin(schema.teams, eq(schema.issues.teamId, schema.teams.id))
		.where(
			and(
				eq(schema.teams.key, teamKey),
				eq(schema.issues.number, number),
				isNull(schema.issues.deletedAt),
			),
		)
		.get();
	return row?.issue;
}

/** Whose issues insights are worked out over: one team's, or one project's from any team. */
export type InsightScope = { teamId: string } | { projectId: string };

/**
 * What insights are worked out from: the live issues of a team or a project, archived ones too,
 * and their status changes, the only history insights read.
 */
export function findInsightSource(
	db: Db,
	scope: InsightScope,
): { issues: InsightIssue[]; activities: Activity[] } {
	const inScope =
		"teamId" in scope
			? eq(schema.issues.teamId, scope.teamId)
			: eq(schema.issues.projectId, scope.projectId);
	// Only the fields insights read, in one query: no description, no field stamps, and no
	// protection lookup per issue (WEB-352).
	const issues: InsightIssue[] = db
		.select({
			id: schema.issues.id,
			teamId: schema.issues.teamId,
			projectId: schema.issues.projectId,
			status: schema.issues.status,
			assigneeId: schema.issues.assigneeId,
			labelIds: schema.issues.labelIds,
			createdAt: schema.issues.createdAt,
			intake: schema.issues.intake,
		})
		.from(schema.issues)
		.where(and(inScope, isNull(schema.issues.deletedAt)))
		.all();
	const activities = db
		.select({ activity: schema.activities })
		.from(schema.activities)
		.innerJoin(schema.issues, eq(schema.issues.id, schema.activities.issueId))
		.where(
			and(
				inScope,
				isNull(schema.issues.deletedAt),
				sql`json_extract(${schema.activities.change}, '$.type') = 'status'`,
			),
		)
		.all()
		.map(({ activity }) => toActivity(activity));
	return { issues, activities };
}

/** A live issue's comments, oldest first. Empty for a deleted or unknown issue. */
export type CommentWithRouting = Comment & {
	routing?: CommentRouting;
	/** For a request that asks for a reply: where it stands and what closed it. */
	decision?: RequestDecision;
};

export function findComments(db: Db, issueId: string): CommentWithRouting[] {
	if (!findIssueById(db, issueId)) return [];
	const rows = db
		.select()
		.from(schema.comments)
		.where(and(eq(schema.comments.issueId, issueId), isNull(schema.comments.deletedAt)))
		.orderBy(asc(schema.comments.createdAt), asc(schema.comments.id))
		.all();
	const decisions = requestDecisions(
		db,
		rows.filter((row) => row.routing?.requires_reply).map((row) => row.id),
	);
	return rows.map((row) => {
		const decision = decisions.get(row.id);
		return {
			...toComment({ ...row, via: null }),
			...(row.routing && { routing: row.routing }),
			...(row.routing?.requires_reply && decision && { decision }),
		};
	});
}

/** A live project's updates, the latest first. */
export function findProjectUpdates(db: Db, projectId: string): ProjectUpdate[] {
	return db
		.select({ update: schema.projectUpdates })
		.from(schema.projectUpdates)
		.innerJoin(schema.projects, eq(schema.projects.id, schema.projectUpdates.projectId))
		.where(
			and(
				eq(schema.projectUpdates.projectId, projectId),
				isNull(schema.projectUpdates.deletedAt),
				isNull(schema.projects.deletedAt),
			),
		)
		.orderBy(desc(schema.projectUpdates.createdAt), desc(schema.projectUpdates.id))
		.all()
		.map(({ update }) => toProjectUpdate(update));
}

/** The pull requests that mention a live issue, oldest first. */
export function findPullRequests(db: Db, issueId: string): PullRequest[] {
	if (!findIssueById(db, issueId)) return [];
	const { issueIds } = schema.pullRequests;
	return db
		.select()
		.from(schema.pullRequests)
		.where(sql`exists (select 1 from json_each(${issueIds}) where value = ${issueId})`)
		.orderBy(asc(schema.pullRequests.createdAt), asc(schema.pullRequests.id))
		.all()
		.map(toPullRequest);
}

/** A live issue's relations, oldest first, from either side. */
export function findRelations(db: Db, issueId: string): IssueRelation[] {
	return db
		.select()
		.from(schema.relations)
		.where(or(eq(schema.relations.issueId, issueId), eq(schema.relations.relatedIssueId, issueId)))
		.orderBy(asc(schema.relations.createdAt), asc(schema.relations.id))
		.all()
		.map(toRelation);
}

/** The teams that have a live issue in each project, by project id. */
export function findProjectTeams(db: Db): Map<string, string[]> {
	// A Map: a project's id is the caller's own and may be "constructor" or "__proto__".
	const teams = new Map<string, string[]>();
	for (const { projectId, teamId } of db
		.selectDistinct({ projectId: schema.issues.projectId, teamId: schema.issues.teamId })
		.from(schema.issues)
		.where(and(isNotNull(schema.issues.projectId), isNull(schema.issues.deletedAt)))
		.all()) {
		if (projectId === null) continue;
		const found = teams.get(projectId);
		if (found) found.push(teamId);
		else teams.set(projectId, [teamId]);
	}
	return teams;
}

/** The team of the issue a comment is on, deleted or not; undefined for no such comment. */
export function findCommentTeam(db: Db, commentId: string): string | undefined {
	return db
		.select({ teamId: schema.issues.teamId })
		.from(schema.comments)
		.innerJoin(schema.issues, eq(schema.issues.id, schema.comments.issueId))
		.where(eq(schema.comments.id, commentId))
		.get()?.teamId;
}

/** The largest sort order in use, so a new issue can go after every other one. */
export function lastSortOrder(db: Db): string | null {
	const row = db
		.select({ value: max(schema.issues.sortOrder) })
		.from(schema.issues)
		.where(isNull(schema.issues.deletedAt))
		.get();
	return row?.value ?? null;
}
