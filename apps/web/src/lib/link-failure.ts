/**
 * What the home page says when a confirmation link sent the browser back with an error code, such
 * as `TOKEN_EXPIRED` or `INVALID_TOKEN`. Only words of ours, whatever the code: anyone can make a
 * link. Null when there is no code.
 */
export function confirmationLinkFailure(
	code: string | undefined,
	verified: boolean,
): string | null {
	if (!code) return null;
	return verified
		? "That confirmation link has expired or was already used. Your address is confirmed, so there is nothing more to do."
		: "That confirmation link has expired or was already used. Your address is not confirmed yet: send yourself a new link.";
}
