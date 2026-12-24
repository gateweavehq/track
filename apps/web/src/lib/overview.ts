import {
	type ActiveIssue,
	type Activity,
	type Comment,
	isActiveIssue,
	type PullRequest,
	type SyncedIssue,
	type Team,
} from "@gateweave/track-protocol";
import { issueKey } from "./issues";
import { type StatusMap, statusOf } from "./statuses";
import type { WaitingRequest } from "./waiting";

const HOUR = 60 * 60 * 1000;

/** How far back "Finished" looks. */
export const FINISHED_WITHIN = 24 * HOUR;
/** An issue in progress with no change and no comment for this long is marked as quiet. */
export const QUIET_AFTER = 3 * 24 * HOUR;

type Issues = ReadonlyMap<string, SyncedIssue>;
type Teams = ReadonlyMap<string, Pick<Team, "key">>;

/** An issue as the overview links to it. */
export interface OverviewIssue {
	id: string;
	key: string;
	title: string;
}

export interface NeedsYou extends OverviewIssue {
	commentId: string;
	authorId: string;
	body: string;
	askedAt: number;
	dueAt: number | null;
	overdue: boolean;
}

export interface InProgress extends OverviewIssue {
	assigneeId: string | null;
	statusName: string;
	/** The last change to the issue, or to a comment on it. */
	lastActivityAt: number;
	quiet: boolean;
}

export interface OpenPullRequest {
	pullRequest: PullRequest;
	issue: OverviewIssue | null;
}

export interface Finished extends OverviewIssue {
	at: number;
}

function linkTo(issue: SyncedIssue, teams: Teams): OverviewIssue | null {
	const team = teams.get(issue.teamId);
	if (!team) return null;
	return { id: issue.id, key: issueKey(team as Team, issue), title: issue.title };
}

/**
 * The requests that wait for the member, in the server's order. One whose comment is not in this
 * copy, because it has not arrived yet or its issue is archived, is named apart, so the page can
 * still lead to it.
 */
export function needsYou(
	requests: readonly WaitingRequest[],
	comments: ReadonlyMap<string, Comment>,
	issues: Issues,
	teams: Teams,
	now: number,
): { items: NeedsYou[]; missing: WaitingRequest[] } {
	const items: NeedsYou[] = [];
	const missing: WaitingRequest[] = [];
	for (const request of requests) {
		const { commentId, dueAt } = request;
		const comment = comments.get(commentId);
		const issue = comment && issues.get(comment.issueId);
		const link = issue && linkTo(issue, teams);
		if (!comment || !link) {
			missing.push(request);
			continue;
		}
		const due = dueAt === null ? null : Date.parse(dueAt);
		items.push({
			...link,
			commentId,
			authorId: comment.authorId,
			body: comment.body,
			askedAt: comment.createdAt,
			dueAt: due,
			overdue: due !== null && due < now,
		});
	}
	return { items, missing };
}

/** Issues in a started status, the most recently active first. */
export function inProgress(
	issues: Issues,
	comments: ReadonlyMap<string, Pick<Comment, "issueId" | "updatedAt">>,
	statuses: StatusMap,
	teams: Teams,
	now: number,
): InProgress[] {
	const started = new Map<string, ActiveIssue>();
	for (const issue of issues.values()) {
		if (!isActiveIssue(issue) || issue.intake) continue;
		if (statusOf(statuses, issue).category === "started") started.set(issue.id, issue);
	}
	const commentedAt = new Map<string, number>();
	for (const { issueId, updatedAt } of comments.values()) {
		if (started.has(issueId) && updatedAt > (commentedAt.get(issueId) ?? 0))
			commentedAt.set(issueId, updatedAt);
	}
	const rows: InProgress[] = [];
	for (const issue of started.values()) {
		const link = linkTo(issue, teams);
		if (!link) continue;
		const lastActivityAt = Math.max(issue.updatedAt, commentedAt.get(issue.id) ?? 0);
		rows.push({
			...link,
			assigneeId: issue.assigneeId,
			statusName: statusOf(statuses, issue).name,
			lastActivityAt,
			quiet: now - lastActivityAt >= QUIET_AFTER,
		});
	}
	return rows.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
}

/** Pull requests open for review, the most recently changed first. Drafts are still being written. */
export function openPullRequests(
	pullRequests: Iterable<PullRequest>,
	issues: Issues,
	teams: Teams,
): OpenPullRequest[] {
	const rows: OpenPullRequest[] = [];
	for (const pullRequest of pullRequests) {
		if (pullRequest.state !== "open") continue;
		const issue = pullRequest.issueIds.map((id) => issues.get(id)).find((found) => found);
		rows.push({ pullRequest, issue: issue ? linkTo(issue, teams) : null });
	}
	return rows.sort((a, b) => b.pullRequest.updatedAt - a.pullRequest.updatedAt);
}

/** A request waiting between other members, ready for the overview's rows. */
export interface BetweenAgents {
	commentId: string;
	key: string;
	title: string;
	authorId: string;
	recipientIds: string[];
	askedAt: number;
	dueAt: number | null;
	overdue: boolean;
}

/**
 * The server's workspace-wide waiting list as rows: the order is the server's (oldest due
 * first), this only parses the deadline and flags what is overdue.
 */
export function waitingBetweenAgents(
	requests: readonly {
		commentId: string;
		key: string;
		title: string;
		authorId: string;
		recipientIds: string[];
		dueAt: string | null;
		askedAt: number;
	}[],
	now: number,
): BetweenAgents[] {
	return requests.map((request) => {
		const due = request.dueAt === null ? null : Date.parse(request.dueAt);
		return {
			commentId: request.commentId,
			key: request.key,
			title: request.title,
			authorId: request.authorId,
			recipientIds: request.recipientIds,
			askedAt: request.askedAt,
			dueAt: due,
			overdue: due !== null && due < now,
		};
	});
}

/**
 * Issues completed within the last day and still completed, the latest first. An issue that was
 * completed twice counts once, at its last completion. A move between two completed statuses is
 * not a completion.
 */
export function finished(
	activities: Iterable<Activity>,
	issues: Issues,
	statuses: StatusMap,
	teams: Teams,
	now: number,
): Finished[] {
	const at = new Map<string, number>();
	for (const { issueId, change, updatedAt } of activities) {
		if (change.type !== "status" || updatedAt < now - FINISHED_WITHIN) continue;
		const issue = issues.get(issueId);
		if (!issue || statusOf(statuses, issue).category !== "completed") continue;
		const category = (status: string) =>
			statusOf(statuses, { teamId: issue.teamId, status }).category;
		if (category(change.from) === "completed" || category(change.to) !== "completed") continue;
		if (updatedAt > (at.get(issueId) ?? 0)) at.set(issueId, updatedAt);
	}
	const rows: Finished[] = [];
	for (const [issueId, time] of at) {
		const issue = issues.get(issueId);
		const link = issue && linkTo(issue, teams);
		if (link) rows.push({ ...link, at: time });
	}
	return rows.sort((a, b) => b.at - a.at);
}
