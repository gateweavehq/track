/**
 * Rules: when something happens to an issue, the workspace acts on it, with no one there. A rule
 * is data in the workspace — a trigger, conditions and actions — which the server evaluates
 * inside the write that caused it, so a rule never fires halfway and never starts a run itself:
 * assigning an agent member is how a rule puts an agent on an issue, through the same path as a
 * person assigning one.
 */

import type { IssuePriority, MemberRole, RelationType } from "./domain";

/** The issue fields a rule can trigger on, for `issue.updated`. */
export const RULE_TRIGGER_FIELDS = ["status", "priority", "assignee", "labels", "dueDate"] as const;
export type RuleTriggerField = (typeof RULE_TRIGGER_FIELDS)[number];

/**
 * What sets a rule off. `issue.updated` with an empty `fields` fires on any change; with fields,
 * only when one of them changed.
 */
export type RuleTrigger =
	| { kind: "issue.created" }
	| { kind: "issue.updated"; fields: RuleTriggerField[] }
	| { kind: "comment.created" };

export const RULE_TRIGGER_KINDS = ["issue.created", "issue.updated", "comment.created"] as const;
export type RuleTriggerKind = (typeof RULE_TRIGGER_KINDS)[number];

/** Conditions are ANDed: every one must hold for the rule to fire. */
export type RuleCondition =
	/** The issue is in this status (a key of one of its team's statuses). */
	| { kind: "status"; is: string }
	| { kind: "priority"; is: IssuePriority }
	/** The issue's assignee is this member, or nobody when `is` is null. */
	| { kind: "assignee"; is: string | null }
	| { kind: "team"; is: string }
	| { kind: "label"; has: string }
	/** Title or description contains the text, ignoring case. */
	| { kind: "text"; contains: string }
	/** Who caused the event is this member. */
	| { kind: "actor"; is: string }
	/** Who caused the event has this role; `agent` matches every agent member. */
	| { kind: "actorRole"; is: MemberRole };

export type RuleAction =
	| { kind: "setStatus"; status: string }
	| { kind: "setPriority"; priority: IssuePriority }
	/** Assigns a member, an agent member included, or nobody when `memberId` is null. */
	| { kind: "assign"; memberId: string | null }
	| { kind: "addLabel"; labelId: string }
	| { kind: "removeLabel"; labelId: string }
	/**
	 * Comments on the issue as the rule. `{{key}}`, `{{title}}` and `{{actor}}` in the body are
	 * filled in from the issue and whoever caused the event.
	 */
	| { kind: "comment"; body: string }
	/** Moves the issue into a cycle of its team, or out of any when `cycleId` is null. */
	| { kind: "moveToCycle"; cycleId: string | null }
	/**
	 * Creates an issue from one of a team's templates and links it to the issue that fired the
	 * rule, as `relation` says.
	 */
	| { kind: "createLinkedIssue"; templateId: string; relation: RelationType };

/**
 * A rule of the workspace. It syncs live like an issue does; the server-only bookkeeping of when
 * it fired lately (for the brake) never leaves the server. A paused rule is an enabled one no
 * more: the brake switches `enabled` off and a person switches it back on.
 */
export interface Rule {
	id: string;
	name: string;
	enabled: boolean;
	trigger: RuleTrigger;
	conditions: RuleCondition[];
	actions: RuleAction[];
	creatorId: string;
	createdAt: number;
	updatedAt: number;
}

/** Rules a workspace holds at most. */
export const MAX_RULES = 100;
/** Conditions and actions one rule holds at most. */
export const MAX_RULE_CONDITIONS = 10;
export const MAX_RULE_ACTIONS = 10;

/** How deep rules may cause each other before the chain is cut and the firing logged as skipped. */
export const MAX_RULE_DEPTH = 3;
/** Firings of one rule in an hour before it pauses itself. */
export const RULE_FIRES_PER_HOUR = 50;
/** Firings of all rules together in an hour before every rule pauses. */
export const WORKSPACE_FIRES_PER_HOUR = 500;

/** What a rule's log records. Entries of a rule are capped; deleting the rule deletes them. */
export const RULE_LOG_KINDS = ["fired", "skipped", "failed", "paused"] as const;
export type RuleLogKind = (typeof RULE_LOG_KINDS)[number];

/**
 * One entry in a rule's log: that it fired on an issue, or why it did not. `detail` says why a
 * skipped or failed one did not run ("depth", "brake", what failed), or null.
 */
export interface RuleLog {
	id: string;
	ruleId: string;
	kind: RuleLogKind;
	detail: string | null;
	/** The issue whose event the rule evaluated, or null when there is none. */
	issueId: string | null;
	at: number;
}

/** Log entries a rule keeps at most; the oldest go as new ones arrive. */
export const MAX_RULE_LOG_ENTRIES = 100;

/** The actor id of the changes a rule makes: never a member's id, so history names the rule. */
export function ruleActorId(ruleId: string): string {
	return `rule:${ruleId}`;
}

/** The rule behind an actor id, or null for every other actor. */
export function ruleIdOfActor(actorId: string): string | null {
	return actorId.startsWith("rule:") ? actorId.slice("rule:".length) : null;
}

/** How one draft condition did in a preview, in the order the form holds them. */
export interface RulePreviewCondition {
	index: number;
	holds: boolean;
}

/**
 * How one draft action would do in a preview. `detail` names the invalid destination as the
 * firing log would, and `comment` is the rendered body of a comment action.
 */
export interface RulePreviewAction {
	index: number;
	valid: boolean;
	detail: string | null;
	comment: string | null;
}

/**
 * A read-only preview of a draft rule against a current issue snapshot. It is not a historical
 * replay: the inputs say what changed and who acted, because neither the coalesced activity list
 * nor the pruned oplog retains every trigger input.
 */
export interface RulePreview {
	issue: { id: string; key: string; title: string };
	triggerMatches: boolean;
	actorRequired: boolean;
	conditions: RulePreviewCondition[];
	actions: RulePreviewAction[];
	/** Whether the draft would fire as a whole: trigger, every condition and every action valid. */
	fires: boolean;
}
