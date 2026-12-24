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
	/** The last change to the issue or comment on it. */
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
 * The requests that wait for the member, in the server's order. One whose comment has not reached
 * this copy yet is left out and counted, so the page can say that something is missing.
 */
export function needsYou(
	requests: readonly WaitingRequest[],
	comments: ReadonlyMap<string, Comment>,
	issues: Issues,
	teams: Teams,
	now: number,
): { items: NeedsYou[]; missing: number } {
	const items: NeedsYou[] = [];
	for (const { commentId, dueAt } of requests) {
		const comment = comments.get(commentId);
		const issue = comment && issues.get(comment.issueId);
		const link = issue && linkTo(issue, teams);
		if (!comment || !link) continue;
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
	return { items, missing: requests.length - items.length };
}

/** Issues in a started status, the most recently active first. */
export function inProgress(
	issues: Issues,
	comments: ReadonlyMap<string, Pick<Comment, "issueId" | "createdAt">>,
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
	for (const { issueId, createdAt } of comments.values()) {
		if (started.has(issueId) && createdAt > (commentedAt.get(issueId) ?? 0))
			commentedAt.set(issueId, createdAt);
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

/**
 * Issues completed within the last day and still completed, the latest first. An issue that was
 * completed twice counts once, at its last completion.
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
		const to = statusOf(statuses, { teamId: issue.teamId, status: change.to });
		if (to.category === "completed" && updatedAt > (at.get(issueId) ?? 0))
			at.set(issueId, updatedAt);
	}
	const rows: Finished[] = [];
	for (const [issueId, time] of at) {
		const issue = issues.get(issueId);
		const link = issue && linkTo(issue, teams);
		if (link) rows.push({ ...link, at: time });
	}
	return rows.sort((a, b) => b.at - a.at);
}
