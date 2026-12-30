import * as v from "valibot";
import { withoutReceived } from "./server-input";

/**
 * A server function's validator from a Valibot schema. TanStack Start takes Valibot as a
 * Standard Schema, but then throws the raw issues as JSON, and Valibot's carry the whole input;
 * Zod's, which these validators were before the protocol moved (AGT-391), did not. This throws
 * what Zod's did, `code`, `path` and `message` per issue, and keeps the caller's input type.
 */
export function valibot<TSchema extends v.GenericSchema>(schema: TSchema) {
	return (input: v.InferInput<TSchema>): v.InferOutput<TSchema> => {
		const result = v.safeParse(schema, input);
		if (result.success) return result.output;
		const issues = result.issues.map((issue) => ({
			code: zodCode(issue),
			path: (issue.path ?? []).map((item) => item.key as PropertyKey),
			// Valibot repeats the refused value in its own messages; a secret must not come back.
			message: withoutReceived(issue),
		}));
		throw new Error(JSON.stringify(issues, undefined, 2));
	};
}

/**
 * The code Zod gave the same problem, so a client that reads the code (a restore over its limit
 * reads `too_big`) still finds it.
 */
function zodCode(issue: v.BaseIssue<unknown>): string {
	const { kind, type, expected } = issue;
	if (/^max_/.test(type)) return "too_big";
	if (/^min_/.test(type) || type === "non_empty") return "too_small";
	if (type === "strict_object" && expected === "never") return "unrecognized_keys";
	if (type === "union" || type === "variant") return "invalid_union";
	if (["picklist", "literal", "enum"].includes(type)) return "invalid_value";
	if (kind === "schema") return "invalid_type";
	if (["regex", "email", "url", "uuid", "iso_date_time", "iso_timestamp"].includes(type))
		return "invalid_format";
	return "custom";
}

/** A workspace's slug, as the Zod validators took it. */
export const slug = v.pipe(v.string(), v.minLength(1));
