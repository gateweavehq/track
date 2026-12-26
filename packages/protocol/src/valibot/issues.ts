import * as v from "valibot";

/** The refusal of an array where an object belongs, in Valibot's wording for a wrong type. */
const notAnArray = v.custom<never>(
	() => false,
	(issue) => `Invalid type: Expected Object but received ${issue.received}`,
);

/**
 * `schema`, but refusing arrays before it reads them. Valibot's `object` and `record` take an
 * array as an object, so `[]` would pass as an empty one; Zod refuses it, and so must we.
 */
export function plain<TSchema extends v.GenericSchema>(schema: TSchema) {
	return v.lazy((input) => (Array.isArray(input) ? notAnArray : schema));
}

/** A path as `z.prettifyError` writes it: `statuses[0]`, `sort.column`, `labels["a b"]`. */
function pathText(issue: v.BaseIssue<unknown>): string {
	let text = "";
	for (const item of issue.path ?? []) {
		const key: unknown = item.key;
		if (typeof key === "number") text += `[${key}]`;
		else if (typeof key !== "string" || /[^\w$]/.test(key))
			text += `[${JSON.stringify(String(key))}]`;
		else text += text ? `.${key}` : key;
	}
	return text;
}

/**
 * Why input was refused, in the layout `z.prettifyError` used, so clients that show the text see
 * the same shape: one `✖` line per problem, shortest paths first, each followed by where it is.
 * Messages we wrote are kept as written; Valibot words the others.
 */
export function formatIssues(issues: readonly v.BaseIssue<unknown>[]): string {
	const lines: string[] = [];
	const sorted = [...issues].sort((a, b) => (a.path?.length ?? 0) - (b.path?.length ?? 0));
	for (const issue of sorted) {
		lines.push(`✖ ${issue.message}`);
		const path = pathText(issue);
		if (path) lines.push(`  → at ${path}`);
	}
	return lines.join("\n");
}
