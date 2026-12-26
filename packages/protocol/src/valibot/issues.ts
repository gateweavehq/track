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

/** A path as `z.prettifyError` writes it: `statuses[0]`, `sort.column`, `labels["a b"]`, even an empty key. */
function pathText(issue: v.BaseIssue<unknown>): string {
	// Segments are counted, not the text so far: an empty key writes nothing but still takes a dot.
	const segments: string[] = [];
	for (const item of issue.path ?? []) {
		const key: unknown = item.key;
		if (typeof key === "number") segments.push(`[${key}]`);
		else if (typeof key !== "string" || /[^\w$]/.test(key))
			segments.push(`[${JSON.stringify(String(key))}]`);
		else {
			if (segments.length) segments.push(".");
			segments.push(key);
		}
	}
	return segments.join("");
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
		if (issue.path?.length) lines.push(`  → at ${pathText(issue)}`);
	}
	return lines.join("\n");
}

/** Zod's `isPlainObject`: an object made by `{}` or `Object.create(null)`, not a Date, a Map or a class's own. */
function isPlainObject(input: unknown): input is Record<PropertyKey, unknown> {
	if (typeof input !== "object" || input === null || Array.isArray(input)) return false;
	const ctor: unknown = (input as { constructor?: unknown }).constructor;
	if (ctor === undefined || typeof ctor !== "function") return true;
	const prototype: unknown = ctor.prototype;
	if (typeof prototype !== "object" || prototype === null || Array.isArray(prototype)) return false;
	return Object.hasOwn(prototype, "isPrototypeOf");
}

/**
 * A record as Zod's `record` and `partialRecord` read one. Valibot's own `record` takes any object,
 * so `new Date(0)` would pass as `{}`, and it drops the keys `constructor` and `prototype` where Zod
 * reads them like any other. So this takes only a plain object and reads every own enumerable key
 * itself, leaving out `__proto__`, which Zod leaves out too.
 */
export function plainRecord<
	TKey extends v.GenericSchema<string, string | number | symbol>,
	TValue extends v.GenericSchema,
>(key: TKey, value: TValue) {
	type Output = v.InferOutput<v.RecordSchema<TKey, TValue, undefined>>;
	return v.pipe(
		v.custom<v.InferInput<v.RecordSchema<TKey, TValue, undefined>>>(
			isPlainObject,
			(issue) => `Invalid type: Expected Object but received ${issue.received}`,
		),
		v.rawTransform<v.InferInput<v.RecordSchema<TKey, TValue, undefined>>, Output>(
			({ dataset, addIssue, NEVER }) => {
				const input = dataset.value as Record<string, unknown>;
				const output: Record<string | number | symbol, unknown> = {};
				let refused = false;
				for (const name of Reflect.ownKeys(input)) {
					if (name === "__proto__" || !Object.prototype.propertyIsEnumerable.call(input, name))
						continue;
					const readKey = typeof name === "string" ? v.safeParse(key, name) : undefined;
					if (typeof name !== "string" || !readKey?.success) {
						addIssue({ message: "Invalid key" });
						refused = true;
						continue;
					}
					const at = {
						type: "object",
						origin: "value",
						input,
						key: name,
						value: input[name],
					} as const;
					const read = v.safeParse(value, input[name]);
					if (read.success) output[readKey.output] = read.output;
					else refused = true;
					for (const { message, path } of read.issues ?? [])
						addIssue({ message, path: [at, ...(path ?? [])] });
				}
				return refused ? NEVER : (output as Output);
			},
		),
	);
}
