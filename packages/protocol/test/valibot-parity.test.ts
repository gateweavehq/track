import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	GROUP_BYS,
	ISSUE_PROPERTIES,
	issueDisplay,
	ORDER_BYS,
	SORT_COLUMNS,
	TABLE_COLUMNS,
} from "../src/display";
import { issueFilters } from "../src/filters";
import {
	NOTIFICATION_KINDS,
	NOTIFICATION_LEVELS,
	notificationSettingsPatch,
} from "../src/notifications";
import { githubRepository } from "../src/sources";
import { MALFORMED_TEXT, userText } from "../src/text";
import * as twin from "../src/valibot";
import { formatIssues, plainRecord } from "../src/valibot";

/** Our own messages: where Zod gives one of these, the twin must give it word for word. */
const OUR_MESSAGES = [MALFORMED_TEXT];

/** A seeded generator (mulberry32), so a failure names an input that comes back on every run. */
function generator(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const random = generator(391);
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
const maybe = (make: () => unknown) => (random() < 0.5 ? undefined : make());

const strings = [
	"",
	"a",
	"eng",
	"Bug",
	"review",
	"Review",
	"9lives",
	"x".repeat(64),
	"x".repeat(65),
	"a\0b",
	"broken \ud83d",
	"\udc00",
	"👩🏽‍💻",
	// Lengths straddling a limit where code points and UTF-16 units differ: Zod counts code points.
	"😀".repeat(64),
	"😀".repeat(65),
	`${"😀".repeat(32)}${"x".repeat(32)}`,
	`${"😀".repeat(32)}${"x".repeat(33)}`,
	"👩🏽‍💻".repeat(16),
	"👩🏽‍💻".repeat(17),
	"e\u0301".repeat(32),
	"e\u0301".repeat(33),
	"\ud83d".repeat(64),
	"current",
	"next",
	" padded ",
];
// Values that pass, so that filters with several properties are still accepted often enough.
const ids = ["eng", "a", "x".repeat(64), "😀".repeat(64), "👩🏽‍💻".repeat(16)];
const keys = ["review", "a", "in_progress"];
const id = () => (random() < 0.5 ? pick(ids) : pick(strings));
const key = () => (random() < 0.5 ? pick(keys) : pick(strings));
const scalars = [null, undefined, 0, 1, 4, 5, -1, 1.5, true, "1", {}, [], [1]];
const anything = (): unknown => (random() < 0.6 ? pick(strings) : pick(scalars));
const list = (item: () => unknown, max: number): unknown => {
	if (random() < 0.1) return pick(scalars);
	const length = random() < 0.1 ? max + 1 : Math.floor(random() * 4);
	return Array.from({ length }, item);
};
const objectOr = (make: () => unknown) => () => (random() < 0.05 ? pick(scalars) : make());
const extra = () => (random() < 0.1 ? { extra: anything() } : {});

const filters = objectOr(() => ({
	teamIds: maybe(() => list(id, 50)),
	statuses: maybe(() => list(key, 100)),
	priorities: maybe(() => list(() => pick([0, 1, 2, 3, 4, 5, "1", null]), 5)),
	assigneeIds: maybe(() => list(() => (random() < 0.3 ? null : id()), 100)),
	projectIds: maybe(() => list(() => (random() < 0.3 ? null : id()), 100)),
	cycles: maybe(() => list(() => (random() < 0.3 ? null : id()), 100)),
	labelIds: maybe(() => list(id, 50)),
	due: maybe(() => pick(["overdue", "week", "none", "soon", null, 1])),
	...extra(),
}));
const display = objectOr(() => ({
	groupBy: maybe(() => pick([...GROUP_BYS, "team", null])),
	orderBy: maybe(() => pick([...ORDER_BYS, "title", 1])),
	properties: maybe(() =>
		list(() => pick([...ISSUE_PROPERTIES, "title"]), ISSUE_PROPERTIES.length),
	),
	columns: maybe(() => list(() => pick([...TABLE_COLUMNS, "x"]), TABLE_COLUMNS.length)),
	sort: maybe(() =>
		random() < 0.2
			? anything()
			: { column: pick([...SORT_COLUMNS, "labels"]), direction: pick(["asc", "desc", "up"]) },
	),
	...extra(),
}));
const patch = (): unknown => {
	if (random() < 0.1) return anything();
	const value: Record<string, unknown> = {};
	for (let count = Math.floor(random() * 4); count > 0; count--) {
		value[pick([...NOTIFICATION_KINDS, "digest"])] = pick([...NOTIFICATION_LEVELS, "push", null]);
	}
	return value;
};

const repository = () =>
	pick([
		"owner/repo",
		"Owner/Repo",
		"  owner/repo  ",
		"gateweavehq/track",
		"a/b",
		"owner/",
		"/repo",
		"owner//repo",
		"owner/repo.git",
		"owner/.",
		"owner/..",
		"owner/re po",
		"owner/re_po.ts",
		"x".repeat(100) + "/" + "y".repeat(120),
		"😀/repo",
		"owner/😀",
		"UPPER/REPO",
		"owner-name/repo_name-1.2",
		1,
		null,
		"",
	]);

const pairs: { name: string; zod: z.ZodType; twin: v.GenericSchema; input: () => unknown }[] = [
	{ name: "userText", zod: userText, twin: twin.userText, input: anything },
	{ name: "issueFilters", zod: issueFilters, twin: twin.issueFilters, input: filters },
	{ name: "issueDisplay", zod: issueDisplay, twin: twin.issueDisplay, input: display },
	{
		name: "notificationSettingsPatch",
		zod: notificationSettingsPatch,
		twin: twin.notificationSettingsPatch,
		input: patch,
	},
	{
		name: "githubRepository",
		zod: githubRepository,
		twin: twin.githubRepository,
		input: repository,
	},
];

const RUNS = 20_000;

describe("Valibot twins answer as the Zod schemas do", () => {
	for (const pair of pairs) {
		it(`${pair.name}: the same decision, output and own messages on ${RUNS} inputs`, () => {
			let accepted = 0;
			let refused = 0;
			for (let run = 0; run < RUNS; run++) {
				const input = pair.input();
				const label = `${pair.name} ${JSON.stringify(input)}`;
				const old = pair.zod.safeParse(input);
				const next = v.safeParse(pair.twin, input);
				expect(next.success, label).toBe(old.success);
				if (old.success && next.success) {
					accepted++;
					expect(next.output, label).toStrictEqual(old.data);
				} else if (!old.success && !next.success) {
					refused++;
					const ours = old.error.issues
						.map((issue) => issue.message)
						.filter((m) => OUR_MESSAGES.includes(m));
					const kept = next.issues.map((issue) => issue.message);
					for (const message of ours) expect(kept, label).toContain(message);
				}
			}
			// Both sides must be exercised, or the comparison proves nothing.
			expect(accepted, "accepted inputs").toBeGreaterThan(RUNS / 20);
			expect(refused, "refused inputs").toBeGreaterThan(RUNS / 20);
		});
	}

	it("refuses an array where an object belongs, as Zod does", () => {
		for (const pair of pairs.slice(1)) {
			expect(pair.zod.safeParse([]).success, pair.name).toBe(false);
			expect(v.safeParse(pair.twin, []).success, pair.name).toBe(false);
		}
		expect(v.safeParse(twin.issueDisplay, { sort: [] }).success).toBe(false);
	});

	it("keeps and checks the keys `constructor` and `prototype` when the key schema takes them", () => {
		const twinRecord = plainRecord(v.string(), v.string());
		const zodRecord = z.record(z.string(), z.string());
		for (const input of [
			{ prototype: "off" },
			{ constructor: "off", a: "b" },
			{ prototype: 42 },
			{ a: 1, constructor: 2 },
		]) {
			const old = zodRecord.safeParse(input);
			const next = v.safeParse(twinRecord, input);
			expect(next.success, JSON.stringify(input)).toBe(old.success);
			if (old.success) expect(next.output).toStrictEqual(old.data);
			else {
				const at = (issues: readonly { path?: readonly unknown[] }[] = []) =>
					issues.map((i) => i.path?.length);
				expect(at(next.issues)).toEqual(at(old.error.issues));
				expect(formatIssues(next.issues ?? [])).toContain(
					`→ at ${String(old.error.issues[0]?.path[0])}`,
				);
			}
		}
	});

	it("answers as Zod for objects that are not plain, and for keys Valibot's record would skip", () => {
		const nullPrototype = Object.assign(Object.create(null), { assigned: "off" });
		class Settings {
			assigned = "off";
		}
		const inputs: unknown[] = [
			new Date(0),
			new Map([["assigned", "off"]]),
			new Settings(),
			nullPrototype,
			Object.create(null),
			{ prototype: "off" },
			{ constructor: "off" },
			JSON.parse('{"__proto__":"off"}'),
			JSON.parse('{"__proto__":"off","assigned":"off"}'),
			{ [Symbol("kind")]: "off" },
			Object.defineProperty({}, "hidden", { value: "off", enumerable: false }),
			{ assigned: "off", constructor: "off" },
		];
		for (const pair of pairs.slice(1)) {
			for (const input of inputs) {
				const old = pair.zod.safeParse(input);
				const next = v.safeParse(pair.twin, input);
				const label = `${pair.name} ${String(input?.constructor?.name)} ${JSON.stringify(input)}`;
				expect(next.success, label).toBe(old.success);
				if (old.success && next.success) expect(next.output, label).toStrictEqual(old.data);
			}
		}
	});
});

describe("string lengths", () => {
	it("count code points, as Zod does, so an emoji counts once", () => {
		const zod = z.string().min(1).max(64);
		const twin64 = v.pipe(v.string(), twin.minChars(1), twin.maxChars(64));
		for (const text of [
			"😀".repeat(64),
			"😀".repeat(65),
			"👩🏽‍💻".repeat(16),
			"👩🏽‍💻".repeat(17),
			"",
			"x",
		]) {
			expect(v.safeParse(twin64, text).success, JSON.stringify(text)).toBe(
				zod.safeParse(text).success,
			);
		}
		const result = v.safeParse(twin64, "😀".repeat(65));
		expect(!result.success && result.issues[0]?.message).toBe(
			"Invalid length: Expected <=64 but received 65",
		);
	});
});

describe("formatIssues", () => {
	it("keeps the layout of z.prettifyError: shortest paths first, array items in brackets", () => {
		const input = { statuses: ["Bad"], teamIds: [] };
		const result = v.safeParse(twin.issueFilters, input);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(twin.formatIssues(result.issues)).toBe(
			[
				"✖ Invalid length: Expected >=1 but received 0",
				"  → at teamIds",
				`✖ Invalid format: Expected ${/^[a-z][a-z0-9_]{0,31}$/} but received "Bad"`,
				"  → at statuses[0]",
			].join("\n"),
		);
		const zod = issueFilters.safeParse(input);
		expect(
			zod.error &&
				z
					.prettifyError(zod.error)
					.split("\n")
					.filter((line) => line.startsWith("  → at ")),
		).toEqual(["  → at teamIds", "  → at statuses[0]"]);
	});

	it("writes every path as z.prettifyError does, an empty key included", () => {
		const paths: PropertyKey[][] = [
			[""],
			["", "a"],
			["a", ""],
			["", 0, ""],
			[0, "a", "b c", 1],
			["$x", "_y", "é"],
			[Symbol("s"), "a"],
		];
		for (const path of paths) {
			const issue = {
				message: "m",
				path: path.map((key) => ({ key })),
			} as unknown as v.BaseIssue<unknown>;
			const zod = new z.ZodError([{ code: "custom", message: "m", path, input: undefined }]);
			expect(twin.formatIssues([issue]), String(path.map(String))).toBe(z.prettifyError(zod));
		}
	});

	it("writes a key that is not a plain name in quotes, and leaves out the path at the top", () => {
		const record = v.record(v.string(), v.number());
		const result = v.safeParse(record, { "two words": "x" });
		expect(!result.success && twin.formatIssues(result.issues)).toBe(
			'✖ Invalid type: Expected number but received "x"\n  → at ["two words"]',
		);
		const top = v.safeParse(twin.userText, "a\0b");
		expect(!top.success && twin.formatIssues(top.issues)).toBe(`✖ ${MALFORMED_TEXT}`);
	});
});
