/**
 * User Timing marks for the numbers the performance budgets (`apps/web/perf`) measure. Marks
 * are cheap, show up in the browser's Performance panel, and cost nothing when nobody looks.
 */

/** Names of the marks the app records. The perf tests read them by these names. */
export const MARK_ISSUE_LIST_SHOWN = "track:issue-list-shown";
/**
 * The workspace route has heard from the server, or from the device when the server can't be
 * reached, that this person may open the workspace. Opening a workspace from the local copy
 * waits for it, so its time since navigation start is the first segment of that open.
 */
export const MARK_SERVER_CHECKED = "track:server-checked";
/** The sync client has read the device's copy of the workspace into its state. */
export const MARK_LOCAL_COPY_LOADED = "track:local-copy-loaded";

/** Whether the mark has been recorded during this page load. */
function marked(name: string): boolean {
	return typeof performance === "undefined" || performance.getEntriesByName(name).length > 0;
}

/**
 * Records that an issue list is on screen, once per page load: the first list a navigation
 * renders from the local replica. Its `startTime` is the time since navigation start, so on a
 * reload it is how long opening the workspace took.
 */
export function markIssueListShown(count: number): void {
	if (marked(MARK_ISSUE_LIST_SHOWN)) return;
	// After the next frame, so the mark means painted rather than merely committed.
	requestAnimationFrame(() => {
		if (marked(MARK_ISSUE_LIST_SHOWN)) return;
		performance.mark(MARK_ISSUE_LIST_SHOWN, { detail: { count } });
	});
}

/**
 * Records `MARK_SERVER_CHECKED` or `MARK_LOCAL_COPY_LOADED`, once per page load, like the list's
 * mark. Opening a second workspace without a reload records nothing, so on a reload the three
 * marks describe one open.
 */
export function markOnce(name: typeof MARK_SERVER_CHECKED | typeof MARK_LOCAL_COPY_LOADED): void {
	if (marked(name)) return;
	performance.mark(name);
}
