import * as v from "valibot";
import { isTimeZone, MAX_CYCLE_WEEKS } from "../cycles";
import {
	AGENT_CHANGE_KINDS,
	ISSUE_LAYOUTS,
	ISSUE_PRIORITIES,
	MAX_ACTIVE_HOLDS,
	MAX_AUTOMATION_MONTHS,
	MAX_LABELS_PER_ISSUE,
	MEMBER_ROLES,
	PROJECT_HEALTHS,
	PROJECT_STATUSES,
	RELATION_TYPES,
} from "../domain";
import { MAX_REPEAT_EVERY, REPEAT_UNITS } from "../repeat";
import { MAX_RULE_ACTIONS, MAX_RULE_CONDITIONS, RULE_TRIGGER_FIELDS } from "../rules";
import { STATUS_CATEGORIES, STATUS_KEY_PATTERN } from "../statuses";
import { isWellFormedText, MALFORMED_TEXT } from "../text";
import { isoDateTimeOffset } from "./datetime";
import { issueDisplay } from "./display";
import { issueFilters } from "./filters";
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

// The pre-transform rule of #615 on the raw input: a question or review request with nobody
// named passes only when the caller wrote requires_reply: false with their own hand. undefined
// is not false here, though the normalization later defaults both to false.
const routingPreRulePasses = (input: RoutingInput) =>
	(input.waiting_on?.length ?? 0) > 0 ||
	(input.type !== "question" && input.type !== "review-request") ||
	input.requires_reply === false;

const PRE_RULE_MESSAGE =
	"A request must name at least one recipient, or set requires_reply to false when it waits on someone outside the workspace.";

const PRE_RULE_FAILED = Symbol("routing-pre-rule-failed");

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
	if (value.waiting_on.length === 0 && value.requires_reply)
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
			const out = { ...clean, ...normalizeRouting(input) } as Record<string, unknown>;
			// The raw input's requires_reply is unreadable after the normalization, so the
			// pre-transform rule's answer rides along hidden; the raw check reads it and deletes it.
			if (!routingPreRulePasses(input))
				Object.defineProperty(out, PRE_RULE_FAILED, {
					value: true,
					configurable: true,
					writable: true,
				});
			return out as ReturnType<typeof normalizeRouting> & typeof clean;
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
			// was skipped: the same messages either way. When the transform ran, the hidden mark
			// says the raw input failed the pre-transform rule; when it was skipped, the value here
			// is the raw input itself, so the rule is computed on it directly.
			const preFailed =
				PRE_RULE_FAILED in input
					? true
					: !routingPreRulePasses(input as Parameters<typeof routingPreRulePasses>[0]);
			if (PRE_RULE_FAILED in input)
				delete (input as Record<string | symbol, unknown>)[PRE_RULE_FAILED];
			if (preFailed) context.addIssue({ message: PRE_RULE_MESSAGE });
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

/** At most this many activities one `activity.undoBatch` reverses, as `../mutations` has it. */
const MAX_BATCH_UNDO_ACTIVITIES = 20;
/** Inbox items one `inbox.update` changes at most, as `../mutations` has it. */
const MAX_INBOX_BATCH = 500;

const intIn = (min: number, max?: number) =>
	max === undefined
		? v.pipe(
				v.number(),
				v.integer(),
				v.check((input: number) => Number.isSafeInteger(input)),
				v.minValue(min),
			)
		: v.pipe(
				v.number(),
				v.integer(),
				v.check((input: number) => Number.isSafeInteger(input)),
				v.minValue(min),
				v.maxValue(max),
			);

const nonEmptyPatch = <T extends v.ObjectEntries>(entries: T) =>
	v.pipe(
		v.partial(v.object(entries)),
		v.check((input) => Object.keys(input as object).length > 0, "Empty patch"),
	);

const commentBodyTwin = text(MAX_COMMENT_BODY_LENGTH, 1);

/** When it was first written in the tracker it is imported from, as `importedCreatedAt` in `../mutations`. */
const importedCreatedAt = v.optional(intIn(Date.UTC(2000, 0, 1)));

const timeZone = v.pipe(
	v.string(),
	minChars(1),
	maxChars(64),
	v.check(isTimeZone, "Not a time zone"),
);

const templateTitle = v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT), maxChars(512));

const templateRepeat = plain(
	v.object({
		every: intIn(1, MAX_REPEAT_EVERY),
		unit: v.picklist(REPEAT_UNITS),
		startsOn: calendarDate,
		timeZone,
	}),
);

const templateFieldsTwin = {
	name: text(64, 1),
	title: templateTitle,
	description,
	priority,
	labelIds: v.pipe(v.array(id), v.maxLength(MAX_LABELS_PER_ISSUE)),
	assigneeId: v.nullable(id),
	repeat: v.nullable(templateRepeat),
};

const cycleNameTwin = text(64, 1);

const cycleSettings = plain(
	v.object({
		weeks: intIn(1, MAX_CYCLE_WEEKS),
		timeZone,
		startsOn: calendarDate,
	}),
);

const laneText = v.pipe(v.string(), minChars(1), maxChars(128));

const holdLabel = v.pipe(v.string(), v.regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/), maxChars(128));

/** What `effectiveCommentRouting` makes of a routing in `../mutations`: the default is no routing at all. */
const effectiveRouting = <
	T extends {
		type: string;
		waiting_on: string[];
		requires_reply: boolean;
		due_at?: string;
		supersedes?: string;
		ack_of?: string;
	},
>(
	value: T,
): T | undefined =>
	value.type === "status" &&
	value.waiting_on.length === 0 &&
	!value.requires_reply &&
	!value.due_at &&
	!value.ack_of &&
	!value.supersedes
		? undefined
		: value;

const routingOptional = v.optional(v.pipe(commentRouting, v.transform(effectiveRouting)));

const sortOrderTwin = sortOrder;

/** The variants of `mutationSchema` in `../mutations`, twin for twin. */
export const mutationSchema = v.variant("name", [
	v.object({
		name: v.literal("team.create"),
		args: plain(v.object({ id, key: teamKey, name: teamName, timeZone: v.optional(timeZone) })),
	}),
	v.object({
		name: v.literal("team.update"),
		args: plain(
			v.object({
				id,
				patch: nonEmptyPatch({
					key: teamKey,
					name: teamName,
					timeZone,
					cycles: v.nullable(cycleSettings),
					archiveAfterMonths: v.nullable(automationMonths),
					closeAfterMonths: v.nullable(automationMonths),
					intakeForm: v.boolean(),
					intakeEmail: v.boolean(),
				}),
			}),
		),
	}),
	v.object({
		name: v.literal("status.create"),
		args: plain(
			v.object({
				teamId: id,
				key: statusKey,
				name: statusName,
				category: statusCategory,
				color: v.optional(v.nullable(labelColor), null),
				sortOrder: sortOrderTwin,
			}),
		),
	}),
	v.object({
		name: v.literal("status.update"),
		args: plain(
			v.object({
				teamId: id,
				key: statusKey,
				patch: nonEmptyPatch({
					name: statusName,
					category: statusCategory,
					color: v.nullable(labelColor),
					sortOrder: sortOrderTwin,
				}),
			}),
		),
	}),
	v.object({
		name: v.literal("status.delete"),
		args: plain(v.object({ teamId: id, key: statusKey, moveTo: statusKey })),
	}),
	v.object({
		name: v.literal("issue.create"),
		args: plain(
			v.object({
				id,
				teamId: id,
				title,
				description: v.optional(description, null),
				status: v.optional(statusKey),
				priority: v.optional(priority, 0),
				assigneeId: v.optional(v.nullable(id), null),
				projectId: v.optional(v.nullable(id), null),
				cycleId: v.optional(v.nullable(id), null),
				parentId: v.optional(v.nullable(id), null),
				startDate: v.optional(v.nullable(calendarDate), null),
				dueDate: v.optional(v.nullable(calendarDate), null),
				estimate: v.optional(v.nullable(estimate), null),
				labelIds: v.optional(v.pipe(v.array(id), v.maxLength(MAX_LABELS_PER_ISSUE)), []),
				sortOrder: sortOrderTwin,
				createdAt: importedCreatedAt,
				intake: v.optional(v.boolean()),
			}),
		),
	}),
	v.object({
		name: v.literal("issue.update"),
		args: plain(
			v.object({
				id,
				baseVersion: intIn(0),
				patch: nonEmptyPatch({
					title,
					description,
					status: statusKey,
					priority,
					assigneeId: v.nullable(id),
					projectId: v.nullable(id),
					cycleId: v.nullable(id),
					parentId: v.nullable(id),
					startDate: v.nullable(calendarDate),
					dueDate: v.nullable(calendarDate),
					estimate: v.nullable(estimate),
					sortOrder: sortOrderTwin,
				}),
			}),
		),
	}),
	v.object({
		name: v.literal("activity.undo"),
		args: plain(v.strictObject({ activityId: id, issueId: id })),
	}),
	v.object({
		name: v.literal("activity.undoBatch"),
		args: plain(
			v.strictObject({
				issueId: id,
				activityIds: v.pipe(
					v.array(id),
					v.minLength(2),
					v.maxLength(MAX_BATCH_UNDO_ACTIVITIES),
					v.check((ids) => new Set(ids).size === ids.length, "Select each activity once"),
				),
			}),
		),
	}),
	v.object({
		name: v.literal("issue.delete"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("issue.archive"),
		args: plain(v.object({ id, archived: v.boolean() })),
	}),
	v.object({
		name: v.literal("issue.accept"),
		args: plain(v.object({ id, status: v.optional(statusKey) })),
	}),
	v.object({
		name: v.literal("issue.decline"),
		args: plain(
			v.object({
				id,
				reply: v.optional(plain(v.object({ id, body: commentBodyTwin }))),
			}),
		),
	}),
	v.object({
		name: v.literal("issue.approve"),
		args: plain(
			v.object({
				id,
				issueId: id,
				issueVersion: intIn(1),
				lane: laneText,
				bindingId: laneText,
				expiresAt: intIn(1),
			}),
		),
	}),
	v.object({
		name: v.literal("issue.revokeApproval"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("holds.initialize"),
		args: plain(
			v.object({
				entries: v.pipe(
					v.array(
						plain(
							v.object({
								id,
								label: holdLabel,
								kind: v.picklist(["release", "incident"]),
							}),
						),
					),
					v.maxLength(MAX_ACTIVE_HOLDS),
				),
			}),
		),
	}),
	v.object({
		name: v.literal("holds.set"),
		args: plain(
			v.object({
				id,
				label: holdLabel,
				kind: v.picklist(["release", "incident"]),
			}),
		),
	}),
	v.object({
		name: v.literal("holds.clear"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("issue.addLabel"),
		args: plain(v.object({ id, labelId: id })),
	}),
	v.object({
		name: v.literal("issue.removeLabel"),
		args: plain(v.object({ id, labelId: id })),
	}),
	v.object({
		name: v.literal("label.create"),
		args: plain(v.object({ id, name: labelName, color: labelColor })),
	}),
	v.object({
		name: v.literal("label.update"),
		args: plain(
			v.object({
				id,
				patch: nonEmptyPatch({ name: labelName, color: labelColor }),
			}),
		),
	}),
	v.object({
		name: v.literal("label.delete"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("project.create"),
		args: plain(
			v.object({
				id,
				name: projectName,
				description: v.optional(description, null),
				status: v.optional(projectStatus, "planned"),
				leadId: v.optional(v.nullable(id), null),
				targetDate: v.optional(v.nullable(calendarDate), null),
			}),
		),
	}),
	v.object({
		name: v.literal("project.update"),
		args: plain(
			v.object({
				id,
				patch: nonEmptyPatch({
					name: projectName,
					description,
					status: projectStatus,
					leadId: v.nullable(id),
					targetDate: v.nullable(calendarDate),
				}),
			}),
		),
	}),
	v.object({
		name: v.literal("project.delete"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("projectUpdate.create"),
		args: plain(
			v.object({
				id,
				projectId: id,
				health: projectHealth,
				body: commentBodyTwin,
				createdAt: importedCreatedAt,
			}),
		),
	}),
	v.object({
		name: v.literal("projectUpdate.update"),
		args: plain(
			v.object({
				id,
				patch: nonEmptyPatch({ health: projectHealth, body: commentBodyTwin }),
			}),
		),
	}),
	v.object({
		name: v.literal("projectUpdate.delete"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("cycle.update"),
		args: plain(
			v.object({
				id,
				patch: nonEmptyPatch({ name: v.nullable(cycleNameTwin) }),
			}),
		),
	}),
	v.object({
		name: v.literal("comment.create"),
		args: plain(
			v.object({
				id,
				issueId: id,
				body: commentBodyTwin,
				routing: routingOptional,
				createdAt: importedCreatedAt,
				idempotencyFingerprint: v.optional(v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/))),
			}),
		),
	}),
	v.object({
		name: v.literal("comment.update"),
		args: plain(v.object({ id, body: commentBodyTwin })),
	}),
	v.object({
		name: v.literal("comment.delete"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("relation.create"),
		args: plain(
			v.object({
				id,
				type: v.picklist(RELATION_TYPES),
				issueId: id,
				relatedIssueId: id,
			}),
		),
	}),
	v.object({
		name: v.literal("relation.delete"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("view.create"),
		args: plain(
			v.object({
				id,
				name: viewName,
				personal: v.optional(v.boolean(), false),
				layout: v.picklist(ISSUE_LAYOUTS),
				filters: issueFilters,
				display: v.nullish(issueDisplay),
			}),
		),
	}),
	v.object({
		name: v.literal("view.update"),
		args: plain(
			v.object({
				id,
				patch: nonEmptyPatch({
					name: viewName,
					personal: v.boolean(),
					layout: v.picklist(ISSUE_LAYOUTS),
					filters: issueFilters,
					display: v.nullable(issueDisplay),
				}),
			}),
		),
	}),
	v.object({
		name: v.literal("view.delete"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("template.create"),
		args: plain(
			v.object({
				id,
				teamId: id,
				name: templateFieldsTwin.name,
				title: v.optional(templateFieldsTwin.title, ""),
				description: v.optional(description, null),
				priority: v.optional(priority, 0),
				labelIds: v.optional(templateFieldsTwin.labelIds, []),
				assigneeId: v.optional(v.nullable(id), null),
				repeat: v.optional(v.nullable(templateRepeat), null),
			}),
		),
	}),
	v.object({
		name: v.literal("template.update"),
		args: plain(
			v.object({
				id,
				patch: nonEmptyPatch(templateFieldsTwin),
			}),
		),
	}),
	v.object({
		name: v.literal("template.delete"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("agent.update"),
		args: plain(
			v.object({
				id,
				patch: nonEmptyPatch({
					proposes: v.pipe(
						v.array(v.picklist(AGENT_CHANGE_KINDS)),
						v.maxLength(AGENT_CHANGE_KINDS.length),
					),
				}),
			}),
		),
	}),
	v.object({
		name: v.literal("proposal.accept"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("proposal.dismiss"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("issue.subscribe"),
		args: plain(v.object({ issueId: id, subscribed: v.boolean() })),
	}),
	v.object({
		name: v.literal("team.followIntake"),
		args: plain(v.object({ teamId: id, following: v.boolean() })),
	}),
	v.object({
		name: v.literal("rule.create"),
		args: plain(
			v.object({
				id,
				name: ruleName,
				enabled: v.optional(v.boolean(), true),
				trigger: ruleTrigger,
				conditions: v.pipe(v.array(ruleCondition), v.maxLength(MAX_RULE_CONDITIONS)),
				actions: v.pipe(v.array(ruleAction), v.minLength(1), v.maxLength(MAX_RULE_ACTIONS)),
			}),
		),
	}),
	v.object({
		name: v.literal("rule.update"),
		args: plain(
			v.object({
				id,
				patch: nonEmptyPatch({
					name: ruleName,
					enabled: v.boolean(),
					trigger: ruleTrigger,
					conditions: v.pipe(v.array(ruleCondition), v.maxLength(MAX_RULE_CONDITIONS)),
					actions: v.pipe(v.array(ruleAction), v.minLength(1), v.maxLength(MAX_RULE_ACTIONS)),
				}),
			}),
		),
	}),
	v.object({
		name: v.literal("rule.delete"),
		args: plain(v.object({ id })),
	}),
	v.object({
		name: v.literal("inbox.update"),
		args: plain(
			v.object({
				items: v.pipe(
					v.array(plain(v.object({ issueId: id, seen: intIn(0) }))),
					v.minLength(1),
					v.maxLength(MAX_INBOX_BATCH),
				),
				patch: nonEmptyPatch({
					read: v.boolean(),
					archived: v.boolean(),
					snoozedUntil: v.nullable(intIn(0)),
				}),
			}),
		),
	}),
]);
