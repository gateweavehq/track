import * as v from "valibot";
import { MAX_CYCLE_WEEKS } from "../cycles";
import {
	ISSUE_PRIORITIES,
	MAX_AUTOMATION_MONTHS,
	MEMBER_ROLES,
	PROJECT_HEALTHS,
	PROJECT_STATUSES,
	RELATION_TYPES,
} from "../domain";
import { MAX_RULE_ACTIONS, MAX_RULE_CONDITIONS, RULE_TRIGGER_FIELDS } from "../rules";
import { STATUS_CATEGORIES, STATUS_KEY_PATTERN } from "../statuses";
import { isWellFormedText, MALFORMED_TEXT } from "../text";
import { isoDateTimeOffset } from "./datetime";
import { plain } from "./issues";
import { maxChars, minChars } from "./length";

/** The longest comment body the tracker keeps, as `../mutations` has it. */
const MAX_COMMENT_BODY_LENGTH = 100_000;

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

/** How a named recipient decided a request, as `../mutations` has it. */
const REQUEST_OUTCOME_VALUES = ["approved", "declined", "blocked"] as const;

/**
 * The routing fields of a comment, as `commentRoutingFields` in `../mutations`. Loose rather than
 * strict here: the strictness is checked together with the rules below, because Zod collects the
 * unrecognized-key issue and still runs the transform and its refinements, and the twin must
 * report the same messages.
 */
export const commentRoutingFields = plain(
	v.looseObject({
		type: v.optional(
			v.picklist(["question", "decision", "ack", "status", "design", "review-request"]),
		),
		waiting_on: v.optional(v.pipe(v.array(id), v.maxLength(100))),
		requires_reply: v.optional(v.boolean()),
		due_at: v.optional(isoDateTimeOffset),
		supersedes: v.optional(id),
		ack_of: v.optional(id),
		outcome: v.optional(v.picklist(REQUEST_OUTCOME_VALUES)),
	}),
);

const ROUTING_KEYS = new Set([
	"type",
	"waiting_on",
	"requires_reply",
	"due_at",
	"supersedes",
	"ack_of",
	"outcome",
]);

type RoutingInput = {
	type?: "question" | "decision" | "ack" | "status" | "design" | "review-request";
	waiting_on?: string[];
	requires_reply?: boolean;
	due_at?: string;
	supersedes?: string;
	ack_of?: string;
	outcome?: "approved" | "declined" | "blocked";
};

const normalizeRouting = (input: RoutingInput) => {
	const waiting_on = [...new Set(input.waiting_on ?? [])].sort();
	return {
		type: input.type ?? ("status" as const),
		waiting_on,
		requires_reply: input.requires_reply ?? waiting_on.length > 0,
		...(input.due_at && { due_at: new Date(input.due_at).toISOString() }),
		...(input.supersedes && { supersedes: input.supersedes }),
		...(input.ack_of && { ack_of: input.ack_of }),
		...(input.outcome && { outcome: input.outcome }),
	};
};

const routingRuleMessages = (value: ReturnType<typeof normalizeRouting>): string[] => {
	const messages: string[] = [];
	if (
		value.waiting_on.length === 0 &&
		!(!value.requires_reply && value.type !== "question" && value.type !== "review-request")
	)
		messages.push("A request must name at least one recipient.");
	if (value.ack_of && value.supersedes) messages.push("Use only one of ack_of and supersedes.");
	if (value.outcome && !value.ack_of)
		messages.push("An outcome answers a request: name it with ack_of.");
	return messages;
};

const routingPipe = (extraKeys: string[]) =>
	v.pipe(
		commentRoutingFields,
		v.transform((input) => {
			// Valibot writes absent optional keys as undefined; Zod does not write them at all. Only
			// the known keys are dropped: an unknown one, even undefined, is strictness's business.
			const clean = { ...input } as Record<string, unknown>;
			for (const key of Object.keys(clean))
				if (ROUTING_KEYS.has(key) && clean[key] === undefined) delete clean[key];
			return { ...clean, ...normalizeRouting(input) };
		}),
		v.rawCheck((context) => {
			// Strict keys first, then the refinements, both after the transform, as Zod reports
			// them. The strict keys are those of the raw input: Valibot drops constructor and
			// prototype keys before this point, so they are taken from the input itself.
			for (const key of extraKeys)
				context.addIssue({ message: `Invalid key: Expected never but received "${key}"` });
			const input = context.dataset.value;
			if (!input || typeof input !== "object" || Array.isArray(input)) return;
			// The normalization is idempotent, so it is computed here whether the transform ran or
			// was skipped: the same messages either way.
			const value = normalizeRouting(input as Parameters<typeof normalizeRouting>[0]);
			for (const message of routingRuleMessages(value)) context.addIssue({ message });
		}),
	);
const routingLenient = routingPipe([]);
const routingStrictnessCache = new Map<string, typeof routingLenient>();
export const commentRouting = v.lazy((rawInput) => {
	if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) return routingLenient;
	const extraKeys = Object.keys(rawInput)
		.filter((key) => !ROUTING_KEYS.has(key))
		.sort();
	if (extraKeys.length === 0) return routingLenient;
	const cacheKey = extraKeys.join("");
	let schema = routingStrictnessCache.get(cacheKey);
	if (!schema) {
		schema = routingPipe(extraKeys);
		routingStrictnessCache.set(cacheKey, schema);
	}
	return schema;
});

/** A rule's name, as `ruleName` in `../mutations`. */
export const ruleName = text(128, 1);

/** The events a rule listens to, as `ruleTriggerSchema` in `../mutations`. Arrays name no kind
 * and are refused either way, so the plain-input wrapper of the other twins is not needed here. */
export const ruleTrigger = v.variant("kind", [
	v.object({ kind: v.literal("issue.created") }),
	v.object({
		kind: v.literal("issue.updated"),
		fields: v.pipe(
			v.array(v.picklist(RULE_TRIGGER_FIELDS)),
			v.maxLength(RULE_TRIGGER_FIELDS.length),
		),
	}),
	v.object({ kind: v.literal("comment.created") }),
]);

/** What a rule requires of the issue, as `ruleConditionSchema` in `../mutations`. */
export const ruleCondition = v.variant("kind", [
	v.object({ kind: v.literal("status"), is: statusKey }),
	v.object({ kind: v.literal("priority"), is: priority }),
	v.object({ kind: v.literal("assignee"), is: v.nullable(id) }),
	v.object({ kind: v.literal("team"), is: id }),
	v.object({ kind: v.literal("label"), has: id }),
	v.object({ kind: v.literal("text"), contains: text(256, 1) }),
	v.object({ kind: v.literal("actor"), is: id }),
	v.object({ kind: v.literal("actorRole"), is: v.picklist(MEMBER_ROLES) }),
]);

const ruleCommentBody = text(MAX_COMMENT_BODY_LENGTH, 1);

/** What a rule does when it fires, as `ruleActionSchema` in `../mutations`. */
export const ruleAction = v.variant("kind", [
	v.object({ kind: v.literal("setStatus"), status: statusKey }),
	v.object({ kind: v.literal("setPriority"), priority }),
	v.object({ kind: v.literal("assign"), memberId: v.nullable(id) }),
	v.object({ kind: v.literal("addLabel"), labelId: id }),
	v.object({ kind: v.literal("removeLabel"), labelId: id }),
	v.object({ kind: v.literal("comment"), body: ruleCommentBody }),
	v.object({ kind: v.literal("moveToCycle"), cycleId: v.nullable(id) }),
	v.object({
		kind: v.literal("createLinkedIssue"),
		templateId: id,
		relation: v.picklist(RELATION_TYPES),
	}),
]);

/** The fields a rule carries, as `ruleFields` in `../mutations`. */
export const ruleFields = {
	name: ruleName,
	enabled: v.boolean(),
	trigger: ruleTrigger,
	conditions: v.pipe(v.array(ruleCondition), v.maxLength(MAX_RULE_CONDITIONS)),
	actions: v.pipe(v.array(ruleAction), v.minLength(1), v.maxLength(MAX_RULE_ACTIONS)),
};
