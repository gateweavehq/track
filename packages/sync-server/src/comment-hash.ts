/** Digest the stored UTF-8 bytes, including whitespace. This tracks edits, unlike the creation fingerprint. */
export async function commentBodyHash(body: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
