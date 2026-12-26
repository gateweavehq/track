import { email } from "@gateweave/track-protocol/valibot";
import * as v from "valibot";

// The owner's list of who may make an account while sign-up is closed ("Who runs this server" in
// docs/architecture.md). Both the page and the server read an entry through here.

export const MAX_ALLOW_ENTRIES = 5000;
export const MAX_ALLOW_NOTE = 200;

const ENTRY_PROBLEM =
	"Enter an email address, or a domain with an @ in front, such as @example.com.";

/**
 * An address in full, or a domain with a leading `@` that covers addresses at exactly that domain and
 * not its subdomains. Trimmed and lowercased, which is how the server compares an address.
 */
export const allowEntry = v.pipe(
	v.string(),
	v.trim(),
	v.toLowerCase(),
	v.maxLength(254, ENTRY_PROBLEM),
	v.check((entry) => {
		const probe = entry.startsWith("@") ? `x${entry}` : entry;
		// A domain is valid when an address at it is, which is how sign-up reads one.
		return (!entry.startsWith("@") || entry.length > 1) && v.safeParse(email(), probe).success;
	}, ENTRY_PROBLEM),
);

/** The owner's own words, such as "from the waitlist". Empty means none. */
export const allowNote = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(MAX_ALLOW_NOTE, `Keep the note to ${MAX_ALLOW_NOTE} characters.`),
	v.transform((note) => note || null),
);

export function isDomainEntry(entry: string): boolean {
	return entry.startsWith("@");
}
