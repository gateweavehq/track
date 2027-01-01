import {
	type DueFilter,
	dayIn,
	type Issue,
	type IssueStatus,
	isActiveIssue,
	type SyncedIssue,
	type Team,
	type WorkflowStatus,
} from "@gateweave/track-protocol";
import { generateKeyBetween } from "fractional-indexing";
import { addDays, today } from "./dates";
import { normalize } from "./normalize";
import { type StatusMap, statusOf } from "./statuses";

/** The human-readable identifier of an issue, e.g. `ENG-42`. */
export function issueKey(team: Pick<Team, "key"> | undefined, issue: Pick<Issue, "number">) {
	return `${team?.key ?? "?"}-${issue.number}`;
}

/** Parses `ENG-42` (in any case) into its team key and number. */
export function parseIssueKey(value: string): { teamKey: string; number: number } | null {
	const match = /^([A-Za-z][A-Za-z0-9]{0,6})-([1-9][0-9]{0,8})$/.exec(value.trim());
	if (!match?.[1] || !match[2]) return null;
	return { teamKey: match[1].toUpperCase(), number: Number(match[2]) };
}

/** When the issue last changed, as far as the replica knows: an archived one, when it was archived. */
export function lastTouched(issue: SyncedIssue): number {
	return isActiveIssue(issue) ? issue.updatedAt : issue.archivedAt;
}

/**
 * Manual order, with the id as a tiebreaker so concurrent inserts still sort the same everywhere.
 * An archived issue's slim row has no manual order: archived issues come last, by number.
 */
export function compareIssues(a: SyncedIssue, b: SyncedIssue): number {
	if (isActiveIssue(a) && isActiveIssue(b)) {
		if (a.sortOrder !== b.sortOrder) return a.sortOrder < b.sortOrder ? -1 : 1;
	} else if (isActiveIssue(a) !== isActiveIssue(b)) {
		return isActiveIssue(a) ? -1 : 1;
	} else if (a.number !== b.number) {
		return a.number - b.number;
	}
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface StatusGroup {
	/** The status that names the group; issues of other teams in it share its key. */
	status: WorkflowStatus;
	issues: Issue[];
}

/**
 * Groups issues by status key, one group per column in its order (see `statusColumns`), even an
 * empty one. Issues in a status that is not a column (one removed or added a moment ago) get a
 * group of their own after the rest, so that no issue goes missing.
 */
export function groupByStatus(
	issues: readonly Issue[],
	columns: readonly WorkflowStatus[],
	statuses: StatusMap,
): StatusGroup[] {
	const groups = new Map<IssueStatus, StatusGroup>(
		columns.map((status) => [status.key, { status, issues: [] }]),
	);
	for (const issue of issues) {
		let group = groups.get(issue.status);
		if (!group) {
			group = { status: statusOf(statuses, issue), issues: [] };
			groups.set(issue.status, group);
		}
		group.issues.push(issue);
	}
	for (const group of groups.values()) group.issues.sort(compareIssues);
	return [...groups.values()];
}

/** A sort order that places a new issue after every existing one. */
export function sortOrderAfter(issues: Iterable<Pick<Issue, "sortOrder">>): string {
	let last: string | null = null;
	for (const issue of issues) {
		if (last === null || issue.sortOrder > last) last = issue.sortOrder;
	}
	return generateKeyBetween(last, null);
}

/**
 * A sort order that places an issue at `index` in `sorted`, a list in display order that does
 * not contain the issue. Issues that share a sort order (two people added them at the same
 * moment) have no room between them, so the issue goes after all of them.
 */
export function sortOrderAt(sorted: readonly Pick<Issue, "sortOrder">[], index: number): string {
	const before = sorted[index - 1]?.sortOrder ?? null;
	const after =
		sorted.slice(Math.max(index, 0)).find((issue) => before === null || issue.sortOrder > before)
			?.sortOrder ?? null;
	return generateKeyBetween(before, after);
}

/**
 * What changes when `issue` moves to `index` among the issues of `status`. `group` holds that
 * status's issues in display order and may include the issue itself; `index` counts positions
 * without it. Returns null when the issue would end up where it already is.
 */
export function planMove(
	group: readonly Issue[],
	issue: Issue,
	status: IssueStatus,
	index: number,
): { status?: IssueStatus; sortOrder: string } | null {
	const fields: { status?: IssueStatus } = status === issue.status ? {} : { status };
	return planPlacement(group, issue, index, fields);
}

/**
 * What changes when `issue` is placed at `index` among `group`, the issues of one group in
 * manual order, which may include the issue itself. `fields` are what moving into the group
 * changes about the issue (none when it is already there). Returns null when nothing would change.
 */
export function planPlacement<F extends object>(
	group: readonly Issue[],
	issue: Issue,
	index: number,
	fields: F,
): (F & { sortOrder: string }) | null {
	const others = group.filter((other) => other.id !== issue.id);
	const target = Math.min(Math.max(index, 0), others.length);
	const unchanged = Object.keys(fields).length === 0;
	if (unchanged && group.findIndex((other) => other.id === issue.id) === target) return null;
	return { ...fields, sortOrder: sortOrderAt(others, target) };
}

/**
 * True if every whitespace-separated term in the query appears in at least one of the fields,
 * ignoring case. An empty query matches everything.
 */
export function matchesQuery(query: string, ...fields: readonly string[]): boolean {
	const terms = normalize(query)
		.split(/\s+/)
		// "ENG-1" is how the key is written; "#1" is how people type it.
		.map((term) => term.replace(/^#+/, ""))
		.filter(Boolean);
	if (terms.length === 0) return true;
	const haystack = fields.map(normalize);
	return terms.every((term) => haystack.some((field) => field.includes(term)));
}

/** The estimates offered when picking one, in points. Agents can set any whole number to 1,000. */
export const ESTIMATE_OPTIONS = [1, 2, 3, 5, 8, 13, 21] as const;

/** "1 point", "5 points". */
export function estimateLabel(points: number): string {
	return points === 1 ? "1 point" : `${points} points`;
}

/** Today in `timeZone`, the issue's team's, or the viewer's where it has none. */
export function todayIn(timeZone: string | null | undefined, now = new Date()): string {
	return timeZone ? dayIn(timeZone, now.getTime()) : today(now);
}

/**
 * True when an open issue's due date has passed where its team counts days. Closed issues are
 * never overdue.
 */
export function isIssueOverdue(
	issue: Pick<Issue, "dueDate">,
	closed: boolean,
	now = new Date(),
	timeZone?: string | null,
): boolean {
	return issue.dueDate !== null && issue.dueDate < todayIn(timeZone, now) && !closed;
}

// Defined with the other filters in the protocol, since saved views store them.
export { DUE_FILTERS, type DueFilter } from "@gateweave/track-protocol";

export const DUE_FILTER_LABELS: Record<DueFilter, string> = {
	overdue: "Overdue",
	week: "Due within a week",
	none: "No due date",
};

/**
 * Whether an issue passes a due-date filter: overdue, due today or in the next six days (open
 * issues only, like overdue), or without a due date.
 */
export function matchesDue(
	issue: Pick<Issue, "dueDate">,
	closed: boolean,
	filter: DueFilter,
	now = new Date(),
	timeZone?: string | null,
): boolean {
	if (filter === "none") return issue.dueDate === null;
	if (filter === "overdue") return isIssueOverdue(issue, closed, now, timeZone);
	const day = todayIn(timeZone, now);
	return (
		issue.dueDate !== null && issue.dueDate >= day && issue.dueDate <= addDays(day, 6) && !closed
	);
}
