import {
	isAdminRole,
	MAX_RULE_LOG_ENTRIES,
	MAX_RULES,
	type MutationArgs,
	type RuleAction,
	type RuleCondition,
	type RuleLogKind,
	type RulePreview,
	type RulePreviewRequest,
	type RuleTrigger,
	type RuleTriggerField,
	ruleActorId,
} from "@gateweave/track-protocol";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import * as schema from "./db/schema";
import type { ChangeSet } from "./log";
import { MutationRejected } from "./rejected";
import { activeMember, type Db, toRule, toRuleLog } from "./state";
import { teamStatuses } from "./statuses";

// Rules: when something happens to an issue, the workspace acts on it, with no one there. This
// module holds the mutations that manage rules and the pure parts of their evaluation; the
// engine itself is in `mutations.ts`, beside the mutation handlers a firing reuses, so a rule's
// action is exactly the write a person would make, validated the same way.

/** Admins manage rules, as they do teams and statuses: a rule acts on the workspace's behalf. */
export function createRule(
	db: Db,
	changes: ChangeSet,
	actor: { member: schema.MemberRow },
	args: MutationArgs<"rule.create">,
) {
	requireAdmin(actor);
	if (findRule(db, args.id)) throw new MutationRejected("invalid", "Rule id already exists");
	const count = db.select({ count: sql<number>`count(*)` }).from(schema.rules).get()?.count ?? 0;
	if (count >= MAX_RULES) {
		throw new MutationRejected("invalid", `A workspace holds at most ${MAX_RULES} rules`);
	}
	validateReferences(db, args.conditions, args.actions);

	const row: schema.RuleRow = {
		...args,
		creatorId: actor.member.userId,
		fireTimes: [],
		createdAt: changes.now,
		updatedAt: changes.now,
	};
	db.insert(schema.rules).values(row).run();
	changes.put("rule", toRule(row));
}

export function updateRule(
	db: Db,
	changes: ChangeSet,
	actor: { member: schema.MemberRow },
	args: MutationArgs<"rule.update">,
) {
	requireAdmin(actor);
	const rule = findRule(db, args.id);
	if (!rule) throw new MutationRejected("not_found", "Rule not found");
	// An admin must be able to stop a rule after a referenced record disappears.
	const pauseOnly = args.patch.enabled === false && Object.keys(args.patch).length === 1;
	if (!pauseOnly) {
		validateReferences(
			db,
			args.patch.conditions ?? rule.conditions,
			args.patch.actions ?? rule.actions,
		);
	}

	const row = db
		.update(schema.rules)
		.set({ ...args.patch, updatedAt: changes.now })
		.where(eq(schema.rules.id, rule.id))
		.returning()
		.get();
	if (row) changes.put("rule", toRule(row));
}

/** Deleting a rule deletes its log with it; what it did stays in the issues' history. */
export function deleteRule(
	db: Db,
	changes: ChangeSet,
	actor: { member: schema.MemberRow },
	args: MutationArgs<"rule.delete">,
) {
	requireAdmin(actor);
	const rule = findRule(db, args.id);
	if (!rule) throw new MutationRejected("not_found", "Rule not found");
	for (const log of db
		.select()
		.from(schema.ruleLogs)
		.where(eq(schema.ruleLogs.ruleId, rule.id))
		.all()) {
		changes.delete("ruleLog", log.id);
	}
	db.delete(schema.ruleLogs).where(eq(schema.ruleLogs.ruleId, rule.id)).run();
	db.delete(schema.rules).where(eq(schema.rules.id, rule.id)).run();
	changes.delete("rule", rule.id);
}

function requireAdmin(actor: { member: schema.MemberRow }) {
	if (!isAdminRole(actor.member.role)) {
		throw new MutationRejected("forbidden", "Only workspace admins can manage rules");
	}
}

export function findRule(db: Db, id: string): schema.RuleRow | undefined {
	return db.select().from(schema.rules).where(eq(schema.rules.id, id)).get();
}

/** Every rule of the workspace, in creation order: the order they evaluate in. */
export function allRules(db: Db): schema.RuleRow[] {
	return db
		.select()
		.from(schema.rules)
		.orderBy(asc(schema.rules.createdAt), asc(schema.rules.id))
		.all();
}

/**
 * What a rule's references must exist at creation: labels, members, teams, templates and cycles
 * it names. Status keys are team-dependent, so they are checked when the rule fires, on the team
 * of the issue at hand, and a failure is logged there.
 */
function validateReferences(db: Db, conditions: RuleCondition[], actions: RuleAction[]) {
	for (const condition of conditions) {
		if (condition.kind === "label") assertLiveLabel(db, condition.has);
		if (condition.kind === "team") assertTeam(db, condition.is);
		if (condition.kind === "assignee" && condition.is !== null) assertMember(db, condition.is);
		if (condition.kind === "actor") assertMember(db, condition.is);
	}
	for (const action of actions) {
		if (action.kind === "assign" && action.memberId !== null) assertMember(db, action.memberId);
		if (action.kind === "addLabel" || action.kind === "removeLabel") {
			assertLiveLabel(db, action.labelId);
		}
		if (action.kind === "createLinkedIssue") {
			const template = db
				.select()
				.from(schema.templates)
				.where(eq(schema.templates.id, action.templateId))
				.get();
			if (!template) throw new MutationRejected("not_found", "Template not found");
		}
		if (action.kind === "moveToCycle" && action.cycleId !== null) {
			const cycle = db
				.select()
				.from(schema.cycles)
				.where(eq(schema.cycles.id, action.cycleId))
				.get();
			if (!cycle) throw new MutationRejected("not_found", "Cycle not found");
		}
	}
}

function assertLiveLabel(db: Db, id: string) {
	const label = db
		.select()
		.from(schema.labels)
		.where(and(eq(schema.labels.id, id), isNull(schema.labels.deletedAt)))
		.get();
	if (!label) throw new MutationRejected("not_found", "Label not found");
}

function assertTeam(db: Db, id: string) {
	if (!db.select().from(schema.teams).where(eq(schema.teams.id, id)).get()) {
		throw new MutationRejected("not_found", "Team not found");
	}
}

function assertMember(db: Db, id: string) {
	if (!activeMember(db, id)) throw new MutationRejected("not_found", "Member not found");
}

// Evaluation, pure parts. The engine in `mutations.ts` decides when these run.

/** Whether the rule's trigger matches what happened. */
export function triggerMatches(
	trigger: RuleTrigger,
	eventType: "issue.created" | "issue.updated" | "comment.created",
	changed: ReadonlySet<RuleTriggerField> | null,
): boolean {
	if (trigger.kind !== eventType) return false;
	if (trigger.kind !== "issue.updated") return true;
	if (trigger.fields.length === 0) return true;
	return trigger.fields.some((field) => changed?.has(field));
}

/** The trigger fields an issue update changed, comparing the rows as the event carries them. */
export function changedTriggerFields(
	issue: schema.IssueRow,
	previous: schema.IssueRow,
): Set<RuleTriggerField> {
	const changed = new Set<RuleTriggerField>();
	if (issue.status !== previous.status) changed.add("status");
	if (issue.priority !== previous.priority) changed.add("priority");
	if (issue.assigneeId !== previous.assigneeId) changed.add("assignee");
	if (issue.dueDate !== previous.dueDate) changed.add("dueDate");
	if (issue.labelIds.join() !== previous.labelIds.join()) changed.add("labels");
	return changed;
}

/**
 * Whether every condition holds for the issue in the state the event left it. `eventActorId` is
 * who caused the event: a member, or the rule whose firing did.
 */
export function conditionsHold(
	db: Db,
	conditions: RuleCondition[],
	issue: schema.IssueRow,
	eventActorId: string,
): boolean {
	return conditions.every((condition) => conditionHolds(db, condition, issue, eventActorId));
}

/** Whether one condition holds, for both firing and the read-only preview. */
export function conditionHolds(
	db: Db,
	condition: RuleCondition,
	issue: schema.IssueRow,
	eventActorId: string,
): boolean {
	switch (condition.kind) {
		case "status":
			return issue.status === condition.is;
		case "priority":
			return issue.priority === condition.is;
		case "assignee":
			return issue.assigneeId === condition.is;
		case "team":
			return issue.teamId === condition.is;
		case "label":
			return issue.labelIds.includes(condition.has);
		case "text": {
			const text = `${issue.title}
${issue.description ?? ""}`.toLowerCase();
			return text.includes(condition.contains.toLowerCase());
		}
		case "actor":
			return eventActorId === condition.is;
		case "actorRole": {
			// Only members have roles; a rule or Track itself matches no role.
			const member = activeMember(db, eventActorId);
			return member?.role === condition.is;
		}
	}
}

/** Fills a comment template's `{{key}}`, `{{title}}` and `{{actor}}` from the issue at hand. */
export function fillCommentTemplate(
	body: string,
	issue: schema.IssueRow,
	teamKey: string,
	actorName: string,
): string {
	const values = { key: `${teamKey}-${issue.number}`, title: issue.title, actor: actorName };
	// Titles and names are text, even when they contain template marks or dollar signs.
	return body.replace(/\{\{(key|title|actor)\}\}/g, (_, name: keyof typeof values) => values[name]);
}

/**
 * One entry in a rule's log, capped at the newest per rule: as an entry arrives, the ones over
 * the cap go, oldest first. Entries sync like everything else, so the log is live in the dialog.
 */
export function writeRuleLog(
	db: Db,
	changes: ChangeSet,
	rule: schema.RuleRow,
	kind: RuleLogKind,
	detail: string | null,
	issueId: string | null,
): void {
	const row: schema.RuleLogRow = {
		id: crypto.randomUUID(),
		ruleId: rule.id,
		kind,
		detail,
		issueId,
		at: changes.now,
	};
	// A rule's log is its own record: the oplog names the rule for it, whoever set the rule off.
	const before = changes.getActor();
	changes.setActor(ruleActorId(rule.id));
	try {
		db.insert(schema.ruleLogs).values(row).run();
		changes.put("ruleLog", toRuleLog(row));

		const entries = db
			.select()
			.from(schema.ruleLogs)
			.where(eq(schema.ruleLogs.ruleId, rule.id))
			.orderBy(asc(schema.ruleLogs.at), asc(schema.ruleLogs.id))
			.all();
		for (const old of entries.slice(0, Math.max(0, entries.length - MAX_RULE_LOG_ENTRIES))) {
			db.delete(schema.ruleLogs).where(eq(schema.ruleLogs.id, old.id)).run();
			changes.delete("ruleLog", old.id);
		}
	} finally {
		changes.setActor(before);
	}
}

/**
 * Whether an action can run on this issue: what it names must exist and fit the issue's team.
 * Checked for every action of a rule before the first runs, so a firing is whole or not at all.
 * Returns why it cannot, or null when it can.
 */
export function validateAction(db: Db, action: RuleAction, issue: schema.IssueRow): string | null {
	switch (action.kind) {
		case "setStatus": {
			const keys = teamStatuses(db, issue.teamId).map((status) => status.key);
			return keys.includes(action.status) ? null : "status";
		}
		case "setPriority":
			return null;
		case "assign":
			if (action.memberId === null) return null;
			return activeMember(db, action.memberId) ? null : "assignee";
		case "addLabel":
		case "removeLabel": {
			const label = db
				.select()
				.from(schema.labels)
				.where(and(eq(schema.labels.id, action.labelId), isNull(schema.labels.deletedAt)))
				.get();
			return label ? null : "label";
		}
		case "comment":
			return null;
		case "moveToCycle": {
			if (action.cycleId === null) return null;
			const cycle = db
				.select()
				.from(schema.cycles)
				.where(eq(schema.cycles.id, action.cycleId))
				.get();
			if (!cycle || cycle.teamId !== issue.teamId) return "cycle";
			return cycle.completedAt === null ? null : "cycle";
		}
		case "createLinkedIssue": {
			const template = db
				.select()
				.from(schema.templates)
				.where(eq(schema.templates.id, action.templateId))
				.get();
			return template ? null : "template";
		}
	}
}

/**
 * Evaluates a draft rule against the issue as it is now, without writing anything. The inputs
 * carry the trigger facts history does not keep whole: which fields changed and who acted.
 */
export function previewRule(db: Db, request: RulePreviewRequest): RulePreview | null {
	const issue = db
		.select()
		.from(schema.issues)
		.where(and(eq(schema.issues.id, request.issueId), isNull(schema.issues.deletedAt)))
		.get();
	if (!issue) return null;
	const actorRequired =
		request.conditions.some(
			(condition) => condition.kind === "actor" || condition.kind === "actorRole",
		) ||
		request.actions.some(
			(action) => action.kind === "comment" && action.body.includes("{{actor}}"),
		);
	const actor = request.actorId === null ? null : activeMember(db, request.actorId);
	if (request.actorId !== null && !actor) {
		throw new MutationRejected("not_found", "Actor not found");
	}
	if (actorRequired && !actor) {
		throw new MutationRejected("invalid", "Choose who acted");
	}

	const team = db.select().from(schema.teams).where(eq(schema.teams.id, issue.teamId)).get();
	const eventActorId = actor?.userId ?? "";
	const changed = new Set(request.changedFields);
	const matches = triggerMatches(request.trigger, request.trigger.kind, changed);
	const conditions = request.conditions.map((condition, index) => ({
		index,
		holds: conditionHolds(db, condition, issue, eventActorId),
	}));
	const actorName = actor?.name ?? "Someone";
	const actions = request.actions.map((action, index) => {
		const detail = validateAction(db, action, issue);
		return {
			index,
			valid: detail === null,
			detail,
			comment:
				action.kind === "comment"
					? fillCommentTemplate(action.body, issue, team?.key ?? "", actorName)
					: null,
		};
	});
	return {
		issue: {
			id: issue.id,
			key: `${team?.key ?? ""}-${issue.number}`,
			title: issue.title,
		},
		triggerMatches: matches,
		actorRequired,
		conditions,
		actions,
		fires: matches && conditions.every(({ holds }) => holds) && actions.every(({ valid }) => valid),
	};
}
