// Same address grammar for the mail sender and public intake form.
export const emailPattern =
	/^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

/**
 * One spelling of an address, for counting only: lower case, without a `+tag`, and without dots
 * where the provider ignores them. What is stored and mailed stays as written.
 */
export function countedAddress(address: string): string {
	const [local = "", domain] = address
		.trim()
		.toLowerCase()
		.split(/@(?=[^@]*$)/);
	if (domain === undefined) return local;
	const untagged = local.split("+")[0] || local;
	const dotless = domain === "gmail.com" || domain === "googlemail.com";
	return `${dotless ? untagged.replaceAll(".", "") : untagged}@${domain}`;
}
