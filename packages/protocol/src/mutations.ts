import { z } from "zod";
import { isTimeZone, MAX_CYCLE_WEEKS } from "./cycles";
import { issueDisplay } from "./display";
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
} from "./domain";
import { issueFilters } from "./filters";
import { MAX_REPEAT_EVERY, REPEAT_UNITS } from "./repeat";
import { MAX_RULE_ACTIONS, MAX_RULE_CONDITIONS, RULE_TRIGGER_FIELDS } from "./rules";
import { STATUS_CATEGORIES, STATUS_KEY_PATTERN } from "./statuses";
import { userText } from "./text";

/** Client-generated ids. UUIDv7 is recommended so ids sort by creation time. */
const id = z.string().min(1).max(64);
export const MAX_BATCH_UNDO_ACTIVITIES = 20;
const teamKey = z
	.string()
	.regex(/^[A-Z][A-Z0-9]{0,6}$/, "1-7 uppercase letters or digits, starting with a letter");
const teamName = userText.trim().min(1).max(64);
const automationMonths = z.number().int().min(1).max(MAX_AUTOMATION_MONTHS);
const title = userText.trim().min(1).max(512);
const description = userText.max(100_000).nullable();
/** The key of one of the team's statuses. */
export const statusKey = z
	.string()
	.regex(STATUS_KEY_PATTERN, "Lowercase letters, digits and underscores, starting with a letter");
const status = statusKey;
const statusName = userText.trim().min(1).max(32);
const statusCategory = z.enum(STATUS_CATEGORIES);
const priority = z.literal(ISSUE_PRIORITIES);
const sortOrder = z.string().min(1).max(128);
const labelName = userText.trim().min(1).max(64);
const labelColor = z.string().regex(/^#[0-9a-f]{6}$/, "A lowercase hex color, like #e5484d");
const projectName = userText.trim().min(1).max(64);
const projectStatus = z.enum(PROJECT_STATUSES);
const projectHealth = z.enum(PROJECT_HEALTHS);
/** `YYYY-MM-DD`, and a day that exists: 2026-02-30 is refused. */
export const calendarDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "A date like 2026-03-31")
	.refine((value) => {
		const date = new Date(`${value}T00:00:00Z`);
		return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
	}, "Not a real calendar date");
/** Points. Teams pick their own scale; 0 is a valid size, for work too small to count. */
export const estimate = z.number().int().min(0).max(1000);
export const MAX_COMMENT_BODY_LENGTH = 100_000;
/** How a named recipient decided a request. A plain ack answers without deciding. */
export const REQUEST_OUTCOMES = ["approved", "declined", "blocked"] as const;
export type RequestOutcome = (typeof REQUEST_OUTCOMES)[number];
/** The request types an outcome may answer; a status or design note has nothing to decide. */
export const DECIDABLE_REQUEST_TYPES = ["question", "decision", "review-request"] as const;
/** A waiting recipient as written: the member's id, email or exact name. The server resolves names and emails to ids, so an entry can be as long as an address. */
const waitingRecipient = userText.trim().min(1).max(254);
export const commentRoutingFields = z.strictObject({
	type: z.enum(["question", "decision", "ack", "status", "design", "review-request"]).optional(),
	waiting_on: z.array(waitingRecipient).max(100).optional(),
	requires_reply: z.boolean().optional(),
	due_at: z.iso.datetime({ offset: true }).optional(),
	supersedes: id.optional(),
	ack_of: id.optional(),
	outcome: z
		.enum(REQUEST_OUTCOMES)
		.optional()
		.describe(
			"With ack_of: your answer to a question, decision or review request: approved, declined or blocked.",
		),
});

export const commentRouting = commentRoutingFields
	// A question or review request may wait on someone outside the workspace, such as an agent
	// without a member, when the caller says so with `requires_reply: false`. Nobody named means
	// nobody can answer it with an outcome, so approvals still come only from members.
	.refine(
		(input) =>
			(input.waiting_on?.length ?? 0) > 0 ||
			(input.type !== "question" && input.type !== "review-request") ||
			input.requires_reply === false,
		"A request must name at least one recipient, or set requires_reply to false when it waits on someone outside the workspace.",
	)
	.transform((input) => {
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
	})
	.refine(
		(value) => value.waiting_on.length > 0 || !value.requires_reply,
		"A request must name at least one recipient.",
	)
	.refine((value) => !value.ack_of || !value.supersedes, "Use only one of ack_of and supersedes.")
	.refine(
		(value) => !value.outcome || value.ack_of,
		"An outcome answers a request: name it with ack_of.",
	);
/** Explicit defaults are equivalent to an ordinary comment, including on retries. */
export function effectiveCommentRouting(value: z.infer<typeof commentRouting> | undefined) {
	if (
		value &&
		value.type === "status" &&
		value.waiting_on.length === 0 &&
		!value.requires_reply &&
		!value.due_at &&
		!value.ack_of &&
		!value.supersedes
	)
		return undefined;
	return value;
}

/** Only the server can mark an attempted answer as unauthorized. */
export type CommentRouting = z.infer<typeof commentRouting> & { rejected_ack_of?: string };

const commentBody = userText.trim().min(1).max(MAX_COMMENT_BODY_LENGTH);
/**
 * When an issue, comment or project update was first written, in the tracker it is imported
 * from (epoch ms). Only admins may set it, and the server keeps it no later than its own clock.
 */
const importedCreatedAt = z
	.number()
	.int()
	.min(Date.UTC(2000, 0, 1))
	.optional();

const viewName = userText.trim().min(1).max(80);
const templateName = userText.trim().min(1).max(64);
/**
 * A template's title may be empty, for the person to write when they use it. It is kept as
 * written, so a prefix such as "Bug: " keeps its space; the issue's title is trimmed as always.
 */
const templateTitle = userText.max(512);
const timeZone = z.string().min(1).max(64).refine(isTimeZone, "Not a time zone");
/** A template's schedule. One that repeats needs a title, which the server checks. */
const templateRepeat = z.object({
	every: z.number().int().min(1).max(MAX_REPEAT_EVERY),
	unit: z.enum(REPEAT_UNITS),
	startsOn: calendarDate,
	timeZone,
});
const templateFields = {
	name: templateName,
	title: templateTitle,
	description,
	priority,
	labelIds: z.array(id).max(MAX_LABELS_PER_ISSUE),
	assigneeId: id.nullable(),
	repeat: templateRepeat.nullable(),
};
const cycleName = userText.trim().min(1).max(64);
/**
 * A team's cycles, as an admin sets them. The cycles that have not started are dated anew: the
 * first starts on `startsOn` and each of the rest the day after the one before ends.
 */
const cycleSettings = z.object({
	weeks: z.number().int().min(1).max(MAX_CYCLE_WEEKS),
	timeZone,
	startsOn: calendarDate,
});
const nonEmpty = (patch: object) => Object.keys(patch).length > 0;

// Rules. The shapes mirror the types in `rules.ts`; what a name or an id refers to is checked on
// the server, which knows the workspace.
const ruleName = userText.trim().min(1).max(128);
export const ruleTriggerSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("issue.created") }),
	z.object({
		kind: z.literal("issue.updated"),
		fields: z.array(z.enum(RULE_TRIGGER_FIELDS)).max(RULE_TRIGGER_FIELDS.length),
	}),
	z.object({ kind: z.literal("comment.created") }),
]);
export const ruleConditionSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("status"), is: statusKey }),
	z.object({ kind: z.literal("priority"), is: priority }),
	z.object({ kind: z.literal("assignee"), is: id.nullable() }),
	z.object({ kind: z.literal("team"), is: id }),
	z.object({ kind: z.literal("label"), has: id }),
	z.object({ kind: z.literal("text"), contains: userText.trim().min(1).max(256) }),
	z.object({ kind: z.literal("actor"), is: id }),
	z.object({ kind: z.literal("actorRole"), is: z.enum(MEMBER_ROLES) }),
]);
const ruleCommentBody = userText.trim().min(1).max(MAX_COMMENT_BODY_LENGTH);
export const ruleActionSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("setStatus"), status: statusKey }),
	z.object({ kind: z.literal("setPriority"), priority }),
	z.object({ kind: z.literal("assign"), memberId: id.nullable() }),
	z.object({ kind: z.literal("addLabel"), labelId: id }),
	z.object({ kind: z.literal("removeLabel"), labelId: id }),
	z.object({ kind: z.literal("comment"), body: ruleCommentBody }),
	z.object({ kind: z.literal("moveToCycle"), cycleId: id.nullable() }),
	z.object({
		kind: z.literal("createLinkedIssue"),
		templateId: id,
		relation: z.enum(RELATION_TYPES),
	}),
]);
const ruleFields = {
	name: ruleName,
	enabled: z.boolean(),
	trigger: ruleTriggerSchema,
	conditions: z.array(ruleConditionSchema).max(MAX_RULE_CONDITIONS),
	actions: z.array(ruleActionSchema).min(1).max(MAX_RULE_ACTIONS),
};

/** Inbox items one `inbox.update` changes at most, as when marking everything read. */
export const MAX_INBOX_BATCH = 500;

export const mutationSchema = z.discriminatedUnion("name", [
	z.object({
		name: z.literal("team.create"),
		args: z.object({ id, key: teamKey, name: teamName }),
	}),
	z.object({
		name: z.literal("team.update"),
		args: z.object({
			id,
			patch: z
				.object({
					key: teamKey,
					name: teamName,
					cycles: cycleSettings.nullable(),
					archiveAfterMonths: automationMonths.nullable(),
					closeAfterMonths: automationMonths.nullable(),
					/** Turns the team's public request form on, with a new link, or off. */
					intakeForm: z.boolean(),
					/** Turns the team's intake email address on, with a new address, or off. */
					intakeEmail: z.boolean(),
				})
				.partial()
				.refine(nonEmpty, "Empty patch"),
		}),
	}),
	// Statuses are named by their team and key, which make their id.
	z.object({
		name: z.literal("status.create"),
		args: z.object({
			teamId: id,
			key: statusKey,
			name: statusName,
			category: statusCategory,
			color: labelColor.nullable().default(null),
			sortOrder,
		}),
	}),
	z.object({
		name: z.literal("status.update"),
		args: z.object({
			teamId: id,
			key: statusKey,
			patch: z
				.object({
					name: statusName,
					category: statusCategory,
					color: labelColor.nullable(),
					sortOrder,
				})
				.partial()
				.refine(nonEmpty, "Empty patch"),
		}),
	}),
	/** Removes a status, moving the team's issues in it to `moveTo`. */
	z.object({
		name: z.literal("status.delete"),
		args: z.object({ teamId: id, key: statusKey, moveTo: statusKey }),
	}),
	z.object({
		name: z.literal("issue.create"),
		args: z.object({
			id,
			teamId: id,
			title,
			description: description.default(null),
			/** Without one, the issue gets its team's first status. */
			status: status.optional(),
			priority: priority.default(0),
			assigneeId: id.nullable().default(null),
			projectId: id.nullable().default(null),
			cycleId: id.nullable().default(null),
			parentId: id.nullable().default(null),
			startDate: calendarDate.nullable().default(null),
			dueDate: calendarDate.nullable().default(null),
			estimate: estimate.nullable().default(null),
			labelIds: z.array(id).max(MAX_LABELS_PER_ISSUE).default([]),
			sortOrder,
			createdAt: importedCreatedAt,
			/** Files the issue as a request in its team's intake. */
			intake: z.boolean().optional(),
		}),
	}),
	z.object({
		name: z.literal("issue.update"),
		args: z.object({
			id,
			/** The issue `version` the client saw when it made the edit. */
			baseVersion: z.number().int().nonnegative(),
			patch: z
				.object({
					title,
					description,
					status,
					priority,
					assigneeId: id.nullable(),
					projectId: id.nullable(),
					cycleId: id.nullable(),
					parentId: id.nullable(),
					startDate: calendarDate.nullable(),
					dueDate: calendarDate.nullable(),
					estimate: estimate.nullable(),
					sortOrder,
				})
				.partial()
				.refine(nonEmpty, "Empty patch"),
		}),
	}),
	z.object({
		name: z.literal("activity.undo"),
		args: z.strictObject({ activityId: id, issueId: id }),
	}),
	z.object({
		name: z.literal("activity.undoBatch"),
		args: z.strictObject({
			issueId: id,
			activityIds: z
				.array(id)
				.min(2)
				.max(MAX_BATCH_UNDO_ACTIVITIES)
				.refine((ids) => new Set(ids).size === ids.length, "Select each activity once"),
		}),
	}),
	z.object({
		name: z.literal("issue.delete"),
		args: z.object({ id }),
	}),
	/** Archives a closed issue, or restores an archived one. */
	z.object({
		name: z.literal("issue.archive"),
		args: z.object({ id, archived: z.boolean() }),
	}),
	// Only people take a request out of intake; agents triage it through proposals.
	/** Moves a request into its team's workflow, keeping its status or moving it to an open one. */
	z.object({
		name: z.literal("issue.accept"),
		args: z.object({ id, status: status.optional() }),
	}),
	/** Cancels a request into its team's first canceled status, with an optional reply. */
	z.object({
		name: z.literal("issue.decline"),
		args: z.object({
			id,
			reply: z.object({ id, body: commentBody }).optional(),
		}),
	}),
	// Only a human owner or admin approves: an agent never holds this authority, whatever
	// workspace role it carries. The approval names the exact issue version its approver saw;
	// the server refuses any other, inside the same transaction as the write.
	z.object({
		name: z.literal("issue.approve"),
		args: z.object({
			id,
			issueId: id,
			issueVersion: z.number().int().positive(),
			lane: z.string().min(1).max(128),
			bindingId: z.string().min(1).max(128),
			expiresAt: z.number().int().positive(),
		}),
	}),
	z.object({
		name: z.literal("issue.revokeApproval"),
		args: z.object({ id }),
	}),
	// Hold state starts unknown after migration: one deliberate human initialization,
	// reconciled against existing sources, writes the first snapshot atomically — empty
	// or with the observed active entries. Unknown is not empty, and the read says so.
	z.object({
		name: z.literal("holds.initialize"),
		args: z.object({
			entries: z
				.array(
					z.object({
						id,
						label: z
							.string()
							.regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
							.max(128),
						kind: z.enum(["release", "incident"]),
					}),
				)
				.max(MAX_ACTIVE_HOLDS),
		}),
	}),
	z.object({
		name: z.literal("holds.set"),
		args: z.object({
			id,
			label: z
				.string()
				.regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
				.max(128),
			kind: z.enum(["release", "incident"]),
		}),
	}),
	z.object({
		name: z.literal("holds.clear"),
		args: z.object({ id }),
	}),
	// Adding and removing labels are set operations rather than a patch of `labelIds`, so that
	// people labeling the same issue at the same time never conflict.
	z.object({
		name: z.literal("issue.addLabel"),
		args: z.object({ id, labelId: id }),
	}),
	z.object({
		name: z.literal("issue.removeLabel"),
		args: z.object({ id, labelId: id }),
	}),
	z.object({
		name: z.literal("label.create"),
		args: z.object({ id, name: labelName, color: labelColor }),
	}),
	z.object({
		name: z.literal("label.update"),
		args: z.object({
			id,
			patch: z
				.object({ name: labelName, color: labelColor })
				.partial()
				.refine(nonEmpty, "Empty patch"),
		}),
	}),
	z.object({
		name: z.literal("label.delete"),
		args: z.object({ id }),
	}),
	z.object({
		name: z.literal("project.create"),
		args: z.object({
			id,
			name: projectName,
			description: description.default(null),
			status: projectStatus.default("planned"),
			leadId: id.nullable().default(null),
			targetDate: calendarDate.nullable().default(null),
		}),
	}),
	z.object({
		name: z.literal("project.update"),
		args: z.object({
			id,
			patch: z
				.object({
					name: projectName,
					description,
					status: projectStatus,
					leadId: id.nullable(),
					targetDate: calendarDate.nullable(),
				})
				.partial()
				.refine(nonEmpty, "Empty patch"),
		}),
	}),
	z.object({
		name: z.literal("project.delete"),
		args: z.object({ id }),
	}),
	// Any member posts an update, agents included. Only the author edits one, so the last edit
	// wins; the author or an admin deletes one.
	z.object({
		name: z.literal("projectUpdate.create"),
		args: z.object({
			id,
			projectId: id,
			health: projectHealth,
			body: commentBody,
			createdAt: importedCreatedAt,
		}),
	}),
	z.object({
		name: z.literal("projectUpdate.update"),
		args: z.object({
			id,
			patch: z
				.object({ health: projectHealth, body: commentBody })
				.partial()
				.refine(nonEmpty, "Empty patch"),
		}),
	}),
	z.object({
		name: z.literal("projectUpdate.delete"),
		args: z.object({ id }),
	}),
	// The server makes cycles; people only name them. A null name puts the number back.
	z.object({
		name: z.literal("cycle.update"),
		args: z.object({
			id,
			patch: z.object({ name: cycleName.nullable() }).partial().refine(nonEmpty, "Empty patch"),
		}),
	}),
	z.object({
		name: z.literal("comment.create"),
		args: z.object({
			id,
			issueId: id,
			body: commentBody,
			routing: commentRouting.transform(effectiveCommentRouting).optional(),
			createdAt: importedCreatedAt,
			idempotencyFingerprint: z
				.string()
				.regex(/^[a-f0-9]{64}$/)
				.optional(),
		}),
	}),
	// Only the author edits a comment, so there is no one to conflict with: the last edit wins.
	z.object({
		name: z.literal("comment.update"),
		args: z.object({ id, body: commentBody }),
	}),
	z.object({
		name: z.literal("comment.delete"),
		args: z.object({ id }),
	}),
	// Any member relates issues, agents included, and nothing about it is proposed. A relation
	// between two issues that already have one replaces it.
	z.object({
		name: z.literal("relation.create"),
		args: z.object({
			id,
			type: z.enum(RELATION_TYPES),
			issueId: id,
			relatedIssueId: id,
		}),
	}),
	z.object({
		name: z.literal("relation.delete"),
		args: z.object({ id }),
	}),
	// Any member saves views. A personal one belongs to whoever makes it; a shared one can be
	// changed by its creator and by admins. `personal` in a patch moves a view between the two.
	z.object({
		name: z.literal("view.create"),
		args: z.object({
			id,
			name: viewName,
			personal: z.boolean().default(false),
			layout: z.enum(ISSUE_LAYOUTS),
			filters: issueFilters,
			display: issueDisplay.nullish(),
		}),
	}),
	z.object({
		name: z.literal("view.update"),
		args: z.object({
			id,
			patch: z
				.object({
					name: viewName,
					personal: z.boolean(),
					layout: z.enum(ISSUE_LAYOUTS),
					filters: issueFilters,
					display: issueDisplay.nullable(),
				})
				.partial()
				.refine(nonEmpty, "Empty patch"),
		}),
	}),
	z.object({
		name: z.literal("view.delete"),
		args: z.object({ id }),
	}),
	// Any member keeps a team's templates, as labels do, up to MAX_TEMPLATES_PER_TEAM a team.
	z.object({
		name: z.literal("template.create"),
		args: z.object({
			id,
			teamId: id,
			name: templateName,
			title: templateTitle.default(""),
			description: description.default(null),
			priority: priority.default(0),
			labelIds: templateFields.labelIds.default([]),
			assigneeId: id.nullable().default(null),
			repeat: templateRepeat.nullable().default(null),
		}),
	}),
	z.object({
		name: z.literal("template.update"),
		args: z.object({
			id,
			patch: z.object(templateFields).partial().refine(nonEmpty, "Empty patch"),
		}),
	}),
	z.object({
		name: z.literal("template.delete"),
		args: z.object({ id }),
	}),
	// Admins only. Agents themselves are made in settings, like people's memberships.
	z.object({
		name: z.literal("agent.update"),
		args: z.object({
			id,
			patch: z
				.object({ proposes: z.array(z.enum(AGENT_CHANGE_KINDS)).max(AGENT_CHANGE_KINDS.length) })
				.partial()
				.refine(nonEmpty, "Empty patch"),
		}),
	}),
	// People decide on agents' proposals; agents never do, their own included.
	z.object({
		name: z.literal("proposal.accept"),
		args: z.object({ id }),
	}),
	z.object({
		name: z.literal("proposal.dismiss"),
		args: z.object({ id }),
	}),
	// A person's own subscriptions and inbox. Agents have neither.
	z.object({
		name: z.literal("issue.subscribe"),
		args: z.object({ issueId: id, subscribed: z.boolean() }),
	}),
	z.object({
		name: z.literal("team.followIntake"),
		args: z.object({ teamId: id, following: z.boolean() }),
	}),
	// Admins only: a rule acts on the workspace's behalf, so who may make one is who may manage
	// the workspace. A rule's log is written by the server alone.
	z.object({
		name: z.literal("rule.create"),
		args: z.object({ id, ...ruleFields, enabled: ruleFields.enabled.default(true) }),
	}),
	z.object({
		name: z.literal("rule.update"),
		args: z.object({
			id,
			patch: z.object(ruleFields).partial().refine(nonEmpty, "Empty patch"),
		}),
	}),
	z.object({
		name: z.literal("rule.delete"),
		args: z.object({ id }),
	}),
	z.object({
		name: z.literal("inbox.update"),
		args: z.object({
			/**
			 * Each item's issue, and the item's `updatedAt` as the client saw it. Reading, archiving
			 * and snoozing skip an item that has had a newer event, which the person has not seen.
			 */
			items: z
				.array(z.object({ issueId: id, seen: z.number().int().nonnegative() }))
				.min(1)
				.max(MAX_INBOX_BATCH),
			patch: z
				.object({
					read: z.boolean(),
					archived: z.boolean(),
					snoozedUntil: z.number().int().nonnegative().nullable(),
				})
				.partial()
				.refine(nonEmpty, "Empty patch"),
		}),
	}),
]);

export type Mutation = z.infer<typeof mutationSchema>;
/** Mutation as written by a client, before schema defaults are applied. */
export type MutationInput = z.input<typeof mutationSchema>;
export type MutationName = Mutation["name"];
export type MutationArgs<N extends MutationName> = Extract<Mutation, { name: N }>["args"];
