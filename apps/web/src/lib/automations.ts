import {
	type Issue,
	isClosedCategory,
	monthsPassed,
	type WorkflowStatus,
} from "@gateweave/track-protocol";

// What a team's automations would change, worked out on the local copy for the settings to show
// before they are saved. The workspace's server decides, by the same rules, in `automations.ts`.

/** The waits the settings offer, in months. */
export const AUTOMATION_CHOICES = [1, 3, 6, 12, 24];

/** The choices, with a wait set some other way (through the API, say) kept among them. */
export function automationChoices(current: number | null): number[] {
	if (current === null || AUTOMATION_CHOICES.includes(current)) return AUTOMATION_CHOICES;
	return [...AUTOMATION_CHOICES, current].sort((a, b) => a - b);
}

export function monthsLabel(months: number): string {
	return months === 1 ? "1 month" : `${months} months`;
}

/** Where closing puts issues: the team's first canceled status, if it has one. */
export function closeTarget(statuses: readonly WorkflowStatus[]): WorkflowStatus | undefined {
	return statuses.find((status) => status.category === "canceled");
}

/** When each issue last got a comment, from the comments of the local copy. */
export function lastCommentAt(
	comments: Iterable<{ issueId: string; createdAt: number }>,
): Map<string, number> {
	const last = new Map<string, number>();
	for (const comment of comments) {
		if (comment.createdAt > (last.get(comment.issueId) ?? 0))
			last.set(comment.issueId, comment.createdAt);
	}
	return last;
}

/**
 * The unarchived issues in these statuses that nobody touched for the months. A comment touches
 * its issue, as on the server: one still discussed is not untouched.
 */
function untouched(
	issues: readonly Issue[],
	keys: ReadonlySet<string>,
	months: number,
	now: number,
	commented: ReadonlyMap<string, number>,
): Issue[] {
	return issues.filter(
		(issue) =>
			issue.archivedAt === null &&
			keys.has(issue.status) &&
			monthsPassed(Math.max(issue.updatedAt, commented.get(issue.id) ?? 0), months, now),
	);
}

/** The team's closed issues that archiving after the months would take now. */
export function dueToArchive(
	issues: readonly Issue[],
	statuses: readonly WorkflowStatus[],
	months: number,
	now = Date.now(),
	commented: ReadonlyMap<string, number> = new Map(),
): Issue[] {
	const closed = statuses.filter((status) => isClosedCategory(status.category));
	return untouched(issues, new Set(closed.map((status) => status.key)), months, now, commented);
}

/** The team's issues nobody started that closing after the months would take now. */
export function dueToClose(
	issues: readonly Issue[],
	statuses: readonly WorkflowStatus[],
	months: number,
	now = Date.now(),
	commented: ReadonlyMap<string, number> = new Map(),
): Issue[] {
	if (!closeTarget(statuses)) return [];
	const waiting = statuses.filter(
		(status) => status.category === "backlog" || status.category === "unstarted",
	);
	return untouched(issues, new Set(waiting.map((status) => status.key)), months, now, commented);
}
