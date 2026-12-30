import * as v from "valibot";

/** The length of `text` in code points, as Zod's `min` and `max` count it: an emoji counts once. */
function codePoints(text: string): number {
	let count = 0;
	for (const _ of text) count++;
	return count;
}

/**
 * At least `min` characters. Valibot's `minLength` counts UTF-16 units, so an emoji would count
 * twice and text Zod accepts could be refused; this counts code points, as Zod does.
 */
export function minChars(min: number) {
	return v.check(
		(text: string) => codePoints(text) >= min,
		(issue) => `Invalid length: Expected >=${min} but received ${codePoints(issue.input)}`,
	);
}

/** At most `max` characters, counted in code points as {@link minChars} explains. */
export function maxChars(max: number) {
	return v.check(
		(text: string) => codePoints(text) <= max,
		(issue) => `Invalid length: Expected <=${max} but received ${codePoints(issue.input)}`,
	);
}
