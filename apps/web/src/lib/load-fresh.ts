/**
 * Leaves the app with a full page load, as after a sign-out: everything the router and the page
 * kept in memory for the last person goes with it, and the next page is read afresh.
 */
export function loadFresh(href: string): void {
	window.location.assign(href);
}
