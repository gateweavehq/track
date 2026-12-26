import * as v from "valibot";
import { SOURCE_PRODUCTS, SOURCE_THRESHOLDS } from "../sources";
import { isWellFormedText, MALFORMED_TEXT } from "../text";
import { plain } from "./issues";
import { maxChars, minChars } from "./length";

// The runtime's own URL parser, typed here because the protocol's tsconfig knows no DOM.
declare const URL: {
	new (input: string): { href: string; protocol: string };
};

/**
 * A GitHub repository as `owner/name`, in one spelling, as `githubRepository` in `../sources`.
 * Zod's `max` counts code points, so the twin uses `maxChars` rather than Valibot's `maxLength`.
 */
export const githubRepository = v.pipe(
	v.string(),
	v.trim(),
	v.toLowerCase(),
	maxChars(200),
	v.regex(/^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/),
);
const trimmedText = (max: number, min = 0) => {
	const base = [v.string(), v.check(isWellFormedText, MALFORMED_TEXT), v.trim()] as const;
	if (min > 0) return v.pipe(...base, minChars(min), maxChars(max));
	return v.pipe(...base, maxChars(max));
};

const untrimmedText = (max: number, min = 0) => {
	const base = [v.string(), v.check(isWellFormedText, MALFORMED_TEXT)] as const;
	if (min > 0) return v.pipe(...base, minChars(min), maxChars(max));
	return v.pipe(...base, maxChars(max));
};

/** A link a signal may carry, as `link` in `../sources`: user text that is a credentialess URL. */
export const link = v.pipe(
	v.string(),
	v.check(isWellFormedText, MALFORMED_TEXT),
	v.check((input) => {
		try {
			const url = new URL(input.trim());
			return /^https?$/.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
		} catch {
			return false;
		}
	}),
	v.transform((input) => new URL(input.trim()).href),
	v.check((value) => !/^https?:\/\/[^/]*@/.test(value), "Use a URL without credentials"),
);

/** An origin: a link of a bare host, kept without the trailing slash the parser writes. */
export const origin = v.pipe(
	link,
	v.check(
		(value) => /^https?:\/\/[^/]+\/$/.test(value),
		"Enter an origin without a path, query or fragment",
	),
	v.transform((value) => value.slice(0, -1)),
);

export const sourceSettingsEntries = {
	name: v.pipe(trimmedText(64, 1), v.regex(/^[^\r\n]+$/)),
	product: v.picklist(SOURCE_PRODUCTS),
	teamId: untrimmedText(64, 1),
	lowestSeverity: v.picklist(SOURCE_THRESHOLDS),
	closeWhenCleared: v.boolean(),
};

/** What a source's settings edit carries, as `sourceUpdateSchema` in `../sources`. */
export const sourceUpdate = plain(v.partial(v.strictObject(sourceSettingsEntries)));

/** Everything opening a source takes, as `sourceSettingsSchema` in `../sources`. */
export const sourceSettings = plain(
	v.strictObject({
		...sourceSettingsEntries,
		lowestSeverity: v.optional(sourceSettingsEntries.lowestSeverity, "high"),
		closeWhenCleared: v.optional(v.boolean(), false),
		linkOrigins: v.array(origin),
	}),
);
