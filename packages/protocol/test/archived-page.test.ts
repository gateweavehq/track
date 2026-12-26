import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { archivedIssuesPage as root } from "../src/messages-schema";
import { archivedIssuesPage as twin } from "../src/valibot";
import { archivedIssuesPage as before } from "./zod-reference/messages-schema";

/** The answer's cursor is an issue's id, so it must take every id the request takes. */
describe("an archived issues page's cursor", () => {
	const cursors: [string, string | null, boolean][] = [
		["none", null, true],
		["empty", "", false],
		["64 letters", "x".repeat(64), true],
		["65 letters", "x".repeat(65), false],
		["33 emoji", "\u{1f600}".repeat(33), true],
		["64 emoji", "\u{1f600}".repeat(64), true],
		["65 emoji", "\u{1f600}".repeat(65), false],
	];
	it.each(cursors)("%s", (_name, next, taken) => {
		const page = { issues: [], comments: [], activities: [], next };
		expect(before.safeParse(page).success).toBe(taken);
		expect(v.safeParse(root, page).success).toBe(taken);
		expect(v.safeParse(twin, page).success).toBe(taken);
	});
});
