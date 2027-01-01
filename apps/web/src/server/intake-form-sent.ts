/**
 * What the request form says once a request is filed: where it went and what happens next,
 * honestly. Nothing is emailed on filing, and without an address nobody can answer. Plain text:
 * the caller escapes it for the page.
 */
export function requestSentText(team: string, workspace: string, emailGiven: boolean): string {
	const filed = `Thanks. Your request is with ${team} at ${workspace}, who will look at it.`;
	return emailGiven
		? `${filed} No copy is emailed to you. What they decide, and any question about it, goes to the address you gave.`
		: `${filed} You left no email address, so they cannot answer you or tell you what they decide.`;
}
