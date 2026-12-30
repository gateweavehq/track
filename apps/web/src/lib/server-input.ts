import * as v from "valibot";

/**
 * A Valibot schema as a server function's validator. TanStack Start reads it through Standard
 * Schema and, on a refusal, throws the issues as JSON. Valibot puts the refused value in every
 * issue and at the end of its own messages ("… but received "abc""), which Zod did not. So only
 * each message, without that end, and its path go out: a push key or a signed OAuth query sent
 * in a bad request is not repeated in the error, nor in any log that keeps it. Messages we wrote
 * ourselves do not end that way and go out as written.
 */
export function serverInput<TSchema extends v.GenericSchema>(
	schema: TSchema,
): { readonly "~standard": v.StandardProps<v.InferInput<TSchema>, v.InferOutput<TSchema>> } {
	return {
		"~standard": {
			version: 1,
			vendor: "valibot",
			validate(value) {
				const result = v.safeParse(schema, value);
				if (result.success) return { value: result.output };
				return {
					issues: result.issues.map((issue) => ({
						message: withoutReceived(issue),
						path: issue.path?.map((item) => item.key as PropertyKey),
					})),
				};
			},
		},
	};
}

export function withoutReceived(issue: v.BaseIssue<unknown>): string {
	// A check with no expected value to name (a URL, an email) writes "Invalid URL: Received …".
	for (const end of [` but received ${issue.received}`, `: Received ${issue.received}`])
		if (issue.message.endsWith(end)) return issue.message.slice(0, -end.length);
	return issue.message;
}

/** A search value that is dropped, not refused, when it is missing or not what was expected. */
export function lenient<TSchema extends v.GenericSchema>(schema: TSchema) {
	return v.fallback(v.optional(schema), undefined);
}

/** Check before parsing, since object schemas strip array indices and can accept [] as {}. */
export function rejectArrays<T extends v.GenericSchema>(schema: T) {
	return v.pipe(
		v.custom<v.InferInput<T>>(
			(value) => typeof value === "object" && value !== null && !Array.isArray(value),
		),
		schema,
	);
}
