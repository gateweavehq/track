import { isWellFormedText, MALFORMED_TEXT } from "@gateweave/track-protocol";
import * as v from "valibot";

// Valibot schemas whose refusals read word for word as Zod's did (AGT-391). Panels answer MCP
// clients with that text, so moving them off Zod may not change it. `own-schemas.test.ts` holds
// these to what Zod said for the recorded cases.

/** What Zod named a value it did not expect: `null`, `array`, `Infinity`, or the `typeof`. */
export function kind(input: unknown): string {
	if (input === null) return "null";
	if (Array.isArray(input)) return "array";
	if (typeof input === "number") {
		if (Number.isNaN(input)) return "NaN";
		if (!Number.isFinite(input)) return "Infinity";
	}
	return typeof input;
}

/** Code points, as Zod's string lengths count them: an emoji counts once. */
function codePoints(text: string): number {
	let count = 0;
	for (const _ of text) count++;
	return count;
}

export function string() {
	return v.string((issue) => `Invalid input: expected string, received ${kind(issue.input)}`);
}

/** At least `min` characters. */
export function minChars(min: number) {
	return v.check(
		(text: string) => codePoints(text) >= min,
		`Too small: expected string to have >=${min} characters`,
	);
}

/** At most `max` characters. */
export function maxChars(max: number) {
	return v.check(
		(text: string) => codePoints(text) <= max,
		`Too big: expected string to have <=${max} characters`,
	);
}

/** User text, as `userText` in the protocol: no NUL and no unpaired surrogate. */
export function userText() {
	return v.pipe(string(), v.check(isWellFormedText, MALFORMED_TEXT));
}

export function array<TItem extends v.GenericSchema>(item: TItem) {
	return v.array(item, (issue) => `Invalid input: expected array, received ${kind(issue.input)}`);
}

export function minItems<TItem>(min: number) {
	return v.minLength<TItem[], number, string>(
		min,
		`Too small: expected array to have >=${min} items`,
	);
}

export function maxItems<TItem>(max: number) {
	return v.maxLength<TItem[], number, string>(
		max,
		`Too big: expected array to have <=${max} items`,
	);
}

/** A safe integer, as Zod's `number().int()`. */
export function safeInteger() {
	return v.custom<number>(
		(input) => typeof input === "number" && Number.isSafeInteger(input),
		(issue) => {
			const input = issue.input;
			if (typeof input !== "number" || !Number.isFinite(input))
				return `Invalid input: expected number, received ${kind(input)}`;
			if (!Number.isInteger(input)) return "Invalid input: expected int, received number";
			return input > 0
				? `Too big: expected int to be <=${Number.MAX_SAFE_INTEGER}`
				: `Too small: expected int to be >=${Number.MIN_SAFE_INTEGER}`;
		},
	);
}

/**
 * An object with exactly these keys, as Zod's `strictObject`: a key left out is read as
 * `undefined` by its own schema, and unknown keys are named together at the top.
 */
export function strictObject<TEntries extends v.ObjectEntries>(entries: TEntries) {
	type Output = v.InferOutput<v.ObjectSchema<TEntries, undefined>>;
	return v.pipe(
		v.custom<Record<string, unknown>>(
			(input) => typeof input === "object" && input !== null && !Array.isArray(input),
			(issue) => `Invalid input: expected object, received ${kind(issue.input)}`,
		),
		v.rawTransform<Record<string, unknown>, Output>(({ dataset, addIssue, NEVER }) => {
			const input = dataset.value;
			const output: Record<string, unknown> = {};
			let refused = false;
			for (const [key, schema] of Object.entries(entries)) {
				const value = input[key];
				const read = v.safeParse(schema, value);
				if (read.success) {
					if (read.output !== undefined || key in input) output[key] = read.output;
					continue;
				}
				refused = true;
				const at = { type: "object", origin: "value", input, key, value } as const;
				for (const { message, path } of read.issues)
					addIssue({ message, path: [at, ...(path ?? [])] });
			}
			const unknown = Object.keys(input).filter((key) => !Object.hasOwn(entries, key));
			if (unknown.length) {
				refused = true;
				const names = unknown.map((key) => JSON.stringify(key)).join(", ");
				addIssue({ message: `Unrecognized key${unknown.length > 1 ? "s" : ""}: ${names}` });
			}
			return refused ? NEVER : (output as Output);
		}),
	);
}
