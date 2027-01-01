import type {
	Cycle,
	IssueTemplate,
	Label,
	Member,
	MemberRole,
	Rule,
	RuleAction,
	RuleCondition,
	RuleTrigger,
	RuleTriggerField,
	Team,
	WorkflowStatus,
} from "@gateweave/track-protocol";
import { cycleName } from "./cycles";

/** Words for what a rule watches, checks and does, so the rules page reads like a sentence. */

export const TEXT = {
	triggerCreated: "an issue is created",
	triggerUpdated: "an issue changes",
	triggerCommented: "someone comments",
	fieldNames: {
		status: "status",
		priority: "priority",
		assignee: "assignee",
		labels: "labels",
		dueDate: "due date",
	} as Record<RuleTriggerField, string>,
	priorityNames: ["No priority", "Urgent", "High", "Medium", "Low"] as const,
	logKinds: {
		fired: "fired",
		skipped: "skipped",
		failed: "failed",
		paused: "paused",
	} as const,
	skipReasons: {
		conditions: "its conditions did not hold",
		depth: "the chain depth cut",
		brake: "its firing limit",
		"workspace brake": "the workspace's firing limit",
	} as Record<string, string>,
};

export function describeTrigger(trigger: RuleTrigger): string {
	switch (trigger.kind) {
		case "issue.created":
			return `When ${TEXT.triggerCreated}`;
		case "issue.updated":
			return trigger.fields.length === 0
				? `When ${TEXT.triggerUpdated}`
				: `When ${trigger.fields.map((field) => TEXT.fieldNames[field]).join(", ")} of an issue changes`;
		case "comment.created":
			return `When ${TEXT.triggerCommented}`;
	}
}

/** What the descriptions name things from: the workspace's synced state, as the page reads it. */
export type RuleNames = {
	teams: Team[];
	/** Every team's live statuses. A rule names a status by key, which several teams can share. */
	statuses: WorkflowStatus[];
	labels: Label[];
	members: ReadonlyMap<string, Member>;
	templates: IssueTemplate[];
	cycles: ReadonlyMap<string, Cycle>;
};

const ROLE_NAMES: Record<MemberRole, string> = {
	owner: "an owner",
	admin: "an admin",
	member: "a member",
	agent: "an agent",
};

export function describeCondition(condition: RuleCondition, names: RuleNames): string {
	switch (condition.kind) {
		case "status":
			return `status is ${statusLabel(condition.is, names)}`;
		case "priority":
			return `priority is ${TEXT.priorityNames[condition.is]}`;
		case "assignee":
			return condition.is === null
				? "the issue is unassigned"
				: `assignee is ${names.members.get(condition.is)?.name ?? "someone since removed"}`;
		case "team":
			return `team is ${names.teams.find((team) => team.id === condition.is)?.key ?? "a removed team"}`;
		case "label":
			return `it has the label ${names.labels.find((label) => label.id === condition.has)?.name ?? "a removed label"}`;
		case "text":
			return `its text contains “${condition.contains}”`;
		case "actor":
			return `${names.members.get(condition.is)?.name ?? "someone since removed"} did it`;
		case "actorRole":
			return `whoever did it is ${ROLE_NAMES[condition.is]}`;
	}
}

function statusLabel(key: string, names: RuleNames): string {
	return names.statuses.find((status) => status.key === key)?.name ?? key;
}

export function describeAction(action: RuleAction, names: RuleNames): string {
	switch (action.kind) {
		case "setStatus":
			return `set its status to ${statusLabel(action.status, names)}`;
		case "setPriority":
			return `set its priority to ${TEXT.priorityNames[action.priority]}`;
		case "assign":
			return action.memberId === null
				? "unassign it"
				: `assign it to ${names.members.get(action.memberId)?.name ?? "someone since removed"}`;
		case "addLabel":
			return `add the label ${names.labels.find((label) => label.id === action.labelId)?.name ?? "a removed label"}`;
		case "removeLabel":
			return `remove the label ${names.labels.find((label) => label.id === action.labelId)?.name ?? "a removed label"}`;
		case "comment":
			return "comment from a template";
		case "moveToCycle":
			return action.cycleId === null
				? "take it out of its cycle"
				: (() => {
						const cycle = names.cycles.get(action.cycleId);
						return `move it to ${cycle ? cycleName(cycle) : "a removed cycle"}`;
					})();
		case "createLinkedIssue":
			return `create a linked issue from the template ${names.templates.find((template) => template.id === action.templateId)?.name ?? "a removed template"}`;
	}
}

/** One line of what the rule does, for the rules list. */
export function describeRule(rule: Rule, names: RuleNames): string {
	const conditions =
		rule.conditions.length === 0
			? ""
			: `, if ${rule.conditions.map((condition) => describeCondition(condition, names)).join(" and ")}`;
	return `${describeTrigger(rule.trigger)}${conditions}: ${rule.actions.map((action) => describeAction(action, names)).join(", ")}.`;
}

/** A recipe is a ready-made shape for the form: one press opens it filled in, to adjust or save. */
export type Recipe = {
	id: string;
	name: string;
	blurb: string;
	rule: Pick<Rule, "name" | "trigger" | "conditions" | "actions">;
};

export const RECIPES: Recipe[] = [
	{
		id: "team-triage",
		name: "Triage new issues",
		blurb: "Assign new issues from one team and give them a label.",
		rule: {
			name: "Triage new issues",
			trigger: { kind: "issue.created" },
			conditions: [{ kind: "team", is: "" }],
			actions: [
				{ kind: "assign", memberId: "" },
				{ kind: "addLabel", labelId: "" },
			],
		},
	},
	{
		id: "urgent-bugs",
		name: "Prioritize labelled bugs",
		blurb: "Set an issue to Urgent when its labels change and it has your bug label.",
		rule: {
			name: "Prioritize labelled bugs",
			trigger: { kind: "issue.updated", fields: ["labels"] },
			conditions: [{ kind: "label", has: "" }],
			actions: [{ kind: "setPriority", priority: 1 }],
		},
	},
];

/** Something a rule's action can name, which a person is about to delete. */
export type RuleUse =
	| { kind: "label" | "template" | "member"; id: string }
	| { kind: "status"; key: string; teamId: string };

function names(action: RuleAction, use: RuleUse): boolean {
	switch (action.kind) {
		case "addLabel":
		case "removeLabel":
			return use.kind === "label" && action.labelId === use.id;
		case "createLinkedIssue":
			return use.kind === "template" && action.templateId === use.id;
		case "assign":
			return use.kind === "member" && action.memberId === use.id;
		case "setStatus":
			return use.kind === "status" && action.status === use.key;
		default:
			return false;
	}
}

/**
 * What to say of the rules that are on and stop once this is gone: one action that cannot run
 * skips the whole rule. Empty when none does. A status is one team's, so a rule held to another
 * team goes on.
 */
export function stoppedRulesNote(rules: readonly Rule[], use: RuleUse): string {
	const count = rules.filter(
		(rule) =>
			rule.enabled &&
			rule.actions.some((action) => names(action, use)) &&
			!(
				use.kind === "status" &&
				rule.conditions.some((when) => when.kind === "team" && when.is !== use.teamId)
			),
	).length;
	if (count === 0) return "";
	const subject = count === 1 ? "1 rule uses it and" : `${count} rules use it and`;
	return use.kind === "status"
		? `${subject} will do nothing on this team's issues.`
		: `${subject} will do nothing.`;
}
