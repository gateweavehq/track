import * as v from "valibot";
import { MAX_CYCLE_WEEKS } from "../cycles";
import {
	ISSUE_PRIORITIES,
	MAX_AUTOMATION_MONTHS,
	PROJECT_HEALTHS,
	PROJECT_STATUSES,
} from "../domain";
import { STATUS_CATEGORIES, STATUS_KEY_PATTERN } from "../statuses";
import { isWellFormedText, MALFORMED_TEXT } from "../text";
import { maxChars, minChars } from "./length";

/**
 * The leaf schemas of `../mutations`, twinned one slice at a time while the mutations schema
 * itself is built (AGT-391). Each is held to its Zod schema word for word in
 * `test/valibot-parity.test.ts`. Nothing reads these yet.
 */

/** userText with trim and a length, the shape most free-text leaves share. */
function text(max: number, min = 0) {
	const checks = [v.trim(), ...(min ? [minChars(min)] : []), maxChars(max)];
	return v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT), ...checks);
}

/** Client-generated ids. UUIDv7 is recommended so ids sort by creation time. */
export const id = v.pipe(v.string(), minChars(1), maxChars(64));

export const teamKey = v.pipe(
	v.string(),
	v.regex(/^[A-Z][A-Z0-9]{0,6}$/, "1-7 uppercase letters or digits, starting with a letter"),
);

export const teamName = text(64, 1);
export const title = text(512, 1);
export const statusName = text(32, 1);
export const labelName = text(64, 1);
export const projectName = text(64, 1);
export const viewName = text(80, 1);
export const description = v.nullable(
	v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT), maxChars(100_000)),
);
export const sortOrder = v.pipe(v.string(), minChars(1), maxChars(128));

/** The key of one of the team's statuses. */
export const statusKey = v.pipe(
	v.string(),
	v.regex(STATUS_KEY_PATTERN, "Lowercase letters, digits and underscores, starting with a letter"),
);

export const statusCategory = v.picklist(STATUS_CATEGORIES);
export const projectStatus = v.picklist(PROJECT_STATUSES);
export const projectHealth = v.picklist(PROJECT_HEALTHS);

/** Zod's `z.literal(ISSUE_PRIORITIES)` takes any one of the array's values, as a picklist does. */
export const priority = v.picklist(ISSUE_PRIORITIES);

export const labelColor = v.pipe(
	v.string(),
	v.regex(/^#[0-9a-f]{6}$/, "A lowercase hex color, like #e5484d"),
);

/**
 * Zod's `int` refuses a number beyond the safe integers; Valibot's `integer` does not,
 * so the check is added wherever a leaf counts things.
 */
const safeInteger = v.check((input: number) => Number.isSafeInteger(input));

/** Points. Teams pick their own scale; 0 is a valid size, for work too small to count. */
export const estimate = v.pipe(
	v.number(),
	v.integer(),
	safeInteger,
	v.minValue(0),
	v.maxValue(1000),
);

export const automationMonths = v.pipe(
	v.number(),
	v.integer(),
	safeInteger,
	v.minValue(1),
	v.maxValue(MAX_AUTOMATION_MONTHS),
);

export const cycleWeeks = v.pipe(
	v.number(),
	v.integer(),
	safeInteger,
	v.minValue(1),
	v.maxValue(MAX_CYCLE_WEEKS),
);

/** `YYYY-MM-DD`, and a day that exists: 2026-02-30 is refused. */
export const calendarDate = v.pipe(
	v.string(),
	v.regex(/^\d{4}-\d{2}-\d{2}$/, "A date like 2026-03-31"),
	v.check((value) => {
		const date = new Date(`${value}T00:00:00Z`);
		return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
	}, "Not a real calendar date"),
);
