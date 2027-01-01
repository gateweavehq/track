import {
	type ActivityChange,
	AGENT_CHANGE_KINDS,
	type CommentVia,
	cutText,
	DECIDABLE_REQUEST_TYPES,
	displayToStore,
	GITHUB_ACTOR_ID,
	ISSUE_UNDO_FIELDS,
	type IssueUndoField,
	isAdminRole,
	isIssueUndoChange,
	isIssueUndoField,
	MAX_COMMENT_BODY_LENGTH,
	MAX_LABELS_PER_ISSUE,
	MAX_REQUESTER_QUOTE_LENGTH,
	MAX_RULE_DEPTH,
	MAX_VIEWS,
	MUTATION_ID_RETENTION_MS,
	type Mutation,
	type MutationArgs,
	type ProposedChange,
	RULE_FIRES_PER_HOUR,
	type RuleAction,
	type RuleTriggerField,
	relationFrom,
	ruleActorId,
	ruleIdOfActor,
	SYSTEM_ACTOR_ID,
	teamZonePatch,
	WORKSPACE_FIRES_PER_HOUR,
} from "@gateweave/track-protocol";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { type ActivityRecording, recordActivity } from "./activity";
import { approveIssue, revokeApproval } from "./approvals";
import { syncArchive } from "./archive";
import { auditMutation } from "./audit";
import { automationsDueNow } from "./automations";
import { scheduleCycles } from "./cycles";
import * as schema from "./db/schema";
import { clearHold, initializeHolds, setHold } from "./holds";
import { followIntake, notify, subscribeToIssue, updateInbox } from "./inbox";
import { ChangeSet, currentVersion, type WriteResult } from "./log";
import { memberName } from "./notifications";
import {
	decide,
	findOpenProposal,
	openProposals,
	patchOf,
	propose,
	proposesChange,
	settleIntakeProposals,
} from "./proposals";
import { createTemplateIssue } from "./recurring";
import { MutationRejected } from "./rejected";
import { movesReminders } from "./reminders";
import { forgetRequester, noteDecision } from "./requesters";
import {
	allRules,
	changedTriggerFields,
	conditionsHold,
	createRule,
	deleteRule,
	fillCommentTemplate,
	triggerMatches,
	updateRule,
	validateAction,
	writeRuleLog,
} from "./rules";
import { indexComment, indexIssue, indexTeamIssues, unindexIssue } from "./search";
import {
	activeMember,
	type Db,
	isOutboundExcluded,
	toComment,
	toCycle,
	toLabel,
	toMember,
	toProject,
	toProjectUpdate,
	toRelation,
	toReplicaActivity,
	toReplicaIssue,
	toRule,
	toTeam,
	toView,
} from "./state";
import {
	assertStatus,
	createStatus,
	defaultStatusKey,
	deleteStatus,
	isClosedStatus,
	seedStatuses,
	teamStatuses,
	updateStatus,
} from "./statuses";
import { createTemplate, deleteTemplate, dropTemplateLabel, updateTemplate } from "./templates";
import { isOpenRequest } from "./waiting";
import { type ChangeEvent, queueDeliveries, queuesIssueUpdate } from "./webhooks";

export interface Actor {
	member: schema.MemberRow;
	clientId: string;
	undoGroup?: string;
	/** How a comment written now was written; unset for the server's own writes. */
	via?: CommentVia;
}

/**
 * Applies a client mutation. Must run inside a storage transaction so a rejection rolls back
 * every write. Re-applying a mutation id returns the original version without writing again.
 */
/**
 * Key material prepared for a mutation outside its transaction, since sealing and digests are
 * asynchronous. Only the server's own preparation fills this; a client's mutation never carries
 * it, and tests that apply a mutation directly get plaintext keys without digests, which the
 * backfill then covers exactly as it covers legacy rows.
 */
export interface MutationPreparation {
	intakeKeys?: {
		form?: { plaintext: string; stored: string; digest: string };
		email?: { plaintext: string; stored: string; digest: string };
	};
}

export function applyMutation(
	db: Db,
	actor: Actor,
	mutationId: string,
	mutation: Mutation,
	now: number,
	preparation?: MutationPreparation,
	skip?: () => boolean,
): WriteResult {
	if (
		(mutation.name === "activity.undo" || mutation.name === "activity.undoBatch") &&
		actor.member.role === "agent"
	) {
		throw new MutationRejected("forbidden", "Only people can undo an agent edit");
	}
	const applied = db
		.select()
		.from(schema.appliedMutations)
		.where(eq(schema.appliedMutations.id, mutationId))
		.get();
	if (applied) {
		if (applied.clientId !== actor.clientId) {
			throw new MutationRejected("invalid", "Mutation id was already used by another client");
		}
		return { version: applied.version, ops: [] };
	}
	// A retry must get its saved version before its own intake request can match.
	if (skip?.()) return { version: currentVersion(db), ops: [] };

	const changes = new ChangeSet(db, actor.member.userId, now);
	// Read before the change, recorded after it; a refused one throws first and records nothing.
	const audit = auditMutation(db, actor.member.userId, mutation);
	let agentIssueEdit: typeof schema.agentIssueEdits.$inferInsert | undefined;
	let candidates: schema.ActivityRow[] | undefined;
	switch (mutation.name) {
		case "team.create":
			createTeam(db, changes, actor, mutation.args);
			break;
		case "team.update":
			updateTeam(db, changes, actor, mutation.args, preparation);
			break;
		case "status.create":
			requireAdmin(actor, "Only workspace admins can manage statuses");
			createStatus(db, changes, mutation.args);
			break;
		case "status.update":
			requireAdmin(actor, "Only workspace admins can manage statuses");
			updateStatus(db, changes, actor.member.userId, mutation.args);
			break;
		case "status.delete":
			requireAdmin(actor, "Only workspace admins can manage statuses");
			deleteStatus(db, changes, actor.member.userId, mutation.args);
			break;
		case "issue.create":
			createIssue(db, changes, actor, mutation.args);
			break;
		case "issue.update": {
			if (
				actor.member.role === "agent" &&
				Object.keys(mutation.args.patch).every(isIssueUndoField)
			) {
				candidates = [];
			}
			const updated = updateIssue(
				db,
				changes,
				actor,
				mutation.args,
				null,
				candidates && { candidates },
			);
			if (updated && actor.member.role === "agent") {
				const { before, after } = updated;
				const edit: typeof schema.agentIssueEdits.$inferInsert.edit = { version: after.version };
				if (before.priority !== after.priority) {
					edit.priority = {
						before: before.priority,
						after: after.priority,
						previousStamp: before.fieldStamps.priority ?? null,
					};
				}
				if (before.estimate !== after.estimate) {
					edit.estimate = {
						before: before.estimate,
						after: after.estimate,
						previousStamp: before.fieldStamps.estimate ?? null,
					};
				}
				if (before.title !== after.title) {
					edit.title = {
						before: before.title,
						after: after.title,
						previousStamp: before.fieldStamps.title ?? null,
					};
				}
				if (ISSUE_UNDO_FIELDS.some((field) => edit[field])) {
					agentIssueEdit = {
						mutationId,
						agentMemberId: actor.member.userId,
						issueId: after.id,
						edit,
					};
				}
			}
			break;
		}
		case "activity.undo":
			undoActivity(db, changes, actor, mutation.args);
			break;
		case "activity.undoBatch":
			undoBatch(db, changes, actor, mutation.args);
			break;
		case "issue.delete":
			deleteIssue(db, changes, mutation.args);
			break;
		case "issue.archive":
			archiveIssue(db, changes, actor, mutation.args);
			break;
		case "issue.accept":
			acceptIssue(db, changes, actor, mutation.args);
			break;
		case "issue.decline":
			declineIssue(db, changes, actor, mutation.args);
			break;
		case "issue.approve":
		case "issue.revokeApproval":
			requirePerson(actor, "Only people hold approval authority");
			requireAdmin(actor, "Only owners and admins hold approval authority");
			if (actor.clientId.startsWith("mcp:")) {
				throw new MutationRejected("forbidden", "Manage approvals in the browser");
			}
			if (mutation.name === "issue.approve") approveIssue(db, now, actor, mutation.args);
			else revokeApproval(db, now, actor, mutation.args);
			break;
		case "holds.initialize":
		case "holds.set":
		case "holds.clear":
			// Two independent guards, as with every act of human authority: a person, and an
			// owner or admin. No agent declares or clears a hold, whatever role it carries.
			requirePerson(actor, "Only people hold this authority");
			requireAdmin(actor, "Only owners and admins hold this authority");
			if (mutation.name === "holds.initialize") initializeHolds(db, now, actor, mutation.args);
			else if (mutation.name === "holds.set") setHold(db, now, actor, mutation.args);
			else clearHold(db, now, actor, mutation.args);
			break;
		case "issue.addLabel":
			addLabel(db, changes, actor, mutation.args);
			break;
		case "issue.removeLabel":
			removeLabel(db, changes, actor, mutation.args);
			break;
		case "label.create":
			createLabel(db, changes, mutation.args);
			break;
		case "label.update":
			updateLabel(db, changes, mutation.args);
			break;
		case "label.delete":
			deleteLabel(db, changes, actor, mutation.args);
			break;
		case "project.create":
			createProject(db, changes, actor, mutation.args);
			break;
		case "project.update":
			updateProject(db, changes, actor, mutation.args);
			break;
		case "project.delete":
			deleteProject(db, changes, actor, mutation.args);
			break;
		case "projectUpdate.create":
			createProjectUpdate(db, changes, actor, mutation.args);
			break;
		case "projectUpdate.update":
			updateProjectUpdate(db, changes, actor, mutation.args);
			break;
		case "projectUpdate.delete":
			deleteProjectUpdate(db, changes, actor, mutation.args);
			break;
		case "cycle.update":
			updateCycle(db, changes, mutation.args);
			break;
		case "comment.create":
			createComment(db, changes, actor, mutation.args);
			break;
		case "comment.update":
			updateComment(db, changes, actor, mutation.args);
			break;
		case "comment.delete":
			deleteComment(db, changes, actor, mutation.args);
			break;
		case "relation.create":
			createRelation(db, changes, actor, mutation.args);
			break;
		case "relation.delete":
			deleteRelation(db, changes, actor, mutation.args);
			break;
		case "view.create":
			createView(db, changes, actor, mutation.args);
			break;
		case "view.update":
			updateView(db, changes, actor, mutation.args);
			break;
		case "view.delete":
			deleteView(db, changes, actor, mutation.args);
			break;
		case "template.create":
			createTemplate(db, changes, mutation.args);
			break;
		case "template.update":
			updateTemplate(db, changes, mutation.args);
			break;
		case "template.delete":
			deleteTemplate(db, changes, mutation.args);
			break;
		case "agent.update":
			updateAgent(db, changes, actor, mutation.args);
			break;
		case "proposal.accept":
			acceptProposal(db, changes, actor, mutation.args);
			break;
		case "proposal.dismiss":
			dismissProposal(db, changes, actor, mutation.args);
			break;
		case "rule.create":
			createRule(db, changes, actor, mutation.args);
			break;
		case "rule.update":
			updateRule(db, changes, actor, mutation.args);
			break;
		case "rule.delete":
			deleteRule(db, changes, actor, mutation.args);
			break;
		case "issue.subscribe":
			subscribeToIssue(db, changes, actor.member, mutation.args);
			break;
		case "team.followIntake":
			followIntake(db, changes, actor.member, mutation.args);
			break;
		case "inbox.update":
			updateInbox(db, changes, actor.member, mutation.args);
			break;
	}
	// Rules run inside the same write, after the mutation's own effects: a rule never fires
	// halfway, and what it does is part of the same transaction the person sees applied.
	const beforeRules = changes.nextVersion;
	fireRules(db, changes, actor);
	// A rule can commit other ops without emitting a change event, including its own log.
	const directOnly =
		candidates?.length &&
		changes.nextVersion === beforeRules &&
		changes.events.length === 1 &&
		changes.proposed.length === 0;
	audit?.(now);

	const imported =
		(mutation.name === "issue.create" || mutation.name === "comment.create") &&
		mutation.args.createdAt !== undefined;
	const email = notify(db, changes, actor.member.userId, imported);
	// Preserve the payload's version for writes that queue deliveries. Only a write that
	// queued none can gain the final activity ops that make its entries undoable.
	const queued = queueDeliveries(db, actor.member, changes.events, changes.nextVersion - 1, now);
	if (directOnly && agentIssueEdit && !email && queued === 0 && candidates) {
		const undo = {
			mutationId,
			until: now + MUTATION_ID_RETENTION_MS,
			version: agentIssueEdit.edit.version,
			...(actor.undoGroup && { group: actor.undoGroup }),
		};
		for (const row of candidates) {
			db.update(schema.activities).set({ undo }).where(eq(schema.activities.id, row.id)).run();
			changes.put("activity", toReplicaActivity({ ...row, undo }));
		}
	}
	const result = changes.result();
	db.insert(schema.appliedMutations)
		.values({ id: mutationId, clientId: actor.clientId, version: result.version, at: now })
		.run();
	if (agentIssueEdit) db.insert(schema.agentIssueEdits).values(agentIssueEdit).run();
	// The alarm plans the next cycle boundary and due-date reminder, which a change to a team's
	// cycles moves, the next email, and the next issue of a template on a schedule.
	// A decision on a request may have someone to email, whom the alarm tells.
	const decided = mutation.name === "issue.accept" || mutation.name === "issue.decline";
	const wake =
		email ||
		decided ||
		movesReminders(changes.events) ||
		(mutation.name === "team.update" && changesSchedule(mutation.args.patch)) ||
		(mutation.name === "template.create" && mutation.args.repeat !== null) ||
		(mutation.name === "template.update" && mutation.args.patch.repeat !== undefined);
	return { ...result, queued, wake, proposed: changes.proposed };
}

/** Whether a change to a team moves what the alarm plans: its cycles, or its automations. */
function changesSchedule(patch: MutationArgs<"team.update">["patch"]): boolean {
	return (
		patch.cycles !== undefined ||
		patch.timeZone !== undefined ||
		patch.archiveAfterMonths !== undefined ||
		patch.closeAfterMonths !== undefined
	);
}

function createTeam(db: Db, changes: ChangeSet, actor: Actor, args: MutationArgs<"team.create">) {
	requireAdmin(actor, "Only workspace admins can manage teams");
	if (findTeam(db, args.id)) throw new MutationRejected("invalid", "Team id already exists");
	assertTeamKeyFree(db, args.key);

	const row: schema.TeamRow = {
		...args,
		timeZone: args.timeZone ?? null,
		cycles: null,
		archiveAfterMonths: null,
		closeAfterMonths: null,
		intakeFormKey: null,
		intakeEmailKey: null,
		intakeFormKeyHash: null,
		intakeEmailKeyHash: null,
		intakeFollowers: [],
		issueCounter: 0,
		createdAt: changes.now,
		updatedAt: changes.now,
	};
	db.insert(schema.teams).values(row).run();
	changes.put("team", toTeam(row));
	seedStatuses(db, changes, row.id);
}

function updateTeam(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"team.update">,
	preparation?: MutationPreparation,
) {
	requireAdmin(actor, "Only workspace admins can manage teams");
	const team = findTeam(db, args.id);
	if (!team) throw new MutationRejected("not_found", "Team not found");
	if (args.patch.key && args.patch.key !== team.key) assertTeamKeyFree(db, args.patch.key, team.id);

	const { cycles: schedule, timeZone, intakeForm, intakeEmail, ...patch } = args.patch;
	// Turned on, the form gets a new link, which retires any it had before. Where the server's
	// preparation sealed and digested one, the row stores that; the unprepared fallback stores
	// plaintext without a digest, which the backfill covers exactly as a legacy row.
	const formKey =
		intakeForm === true
			? (preparation?.intakeKeys?.form ?? { stored: newFormKey(), digest: null })
			: null;
	const emailKey =
		intakeEmail === true
			? (preparation?.intakeKeys?.email ?? { stored: newEmailKey(), digest: null })
			: null;
	const form =
		intakeForm === undefined
			? {}
			: { intakeFormKey: formKey?.stored ?? null, intakeFormKeyHash: formKey?.digest ?? null };
	const email =
		intakeEmail === undefined
			? {}
			: { intakeEmailKey: emailKey?.stored ?? null, intakeEmailKeyHash: emailKey?.digest ?? null };
	// Whoever opens a way in hears of what comes through it, until they choose not to. A new link
	// opens nothing, so it leaves alone someone who stopped following.
	const opened =
		(intakeForm === true && team.intakeFormKey === null) ||
		(intakeEmail === true && team.intakeEmailKey === null);
	const followers =
		opened && !team.intakeFollowers.includes(actor.member.userId)
			? { intakeFollowers: [...team.intakeFollowers, actor.member.userId] }
			: {};
	const row = db
		.update(schema.teams)
		.set({
			...patch,
			...form,
			...email,
			...followers,
			...teamZonePatch(team, { timeZone, cycles: schedule }),
			updatedAt: changes.now,
		})
		.where(eq(schema.teams.id, team.id))
		.returning()
		.get();
	if (row) changes.put("team", toTeam(row));
	if (schedule !== undefined) scheduleCycles(db, changes, team, schedule, actor.member.userId);
	// Automations turned on or changed run at the next alarm, which the write wakes.
	if (patch.archiveAfterMonths || patch.closeAfterMonths) automationsDueNow(db, changes.now);
	// The team's issue keys changed with it.
	if (row && row.key !== team.key) indexTeamIssues(db, team.id);
}

/** The secret in a request form's link: 128 random bits, as 32 hex digits. */
export function newFormKey(): string {
	return crypto.randomUUID().replaceAll("-", "");
}

/**
 * The secret in an intake email address: 80 random bits as 16 lowercase base32 letters and
 * digits, which survive mail systems that change the case of addresses.
 */
export function newEmailKey(): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return Array.from(bytes, (byte) => alphabet[byte % 32]).join("");
}

function createIssue(db: Db, changes: ChangeSet, actor: Actor, args: MutationArgs<"issue.create">) {
	const team = findTeam(db, args.teamId);
	if (!team) throw new MutationRejected("not_found", "Team not found");
	if (db.select().from(schema.issues).where(eq(schema.issues.id, args.id)).get()) {
		throw new MutationRejected("invalid", "Issue id already exists");
	}
	const createdAt = importedTime(actor, changes, args.createdAt);
	const first = defaultStatusKey(db, team.id);
	const requestedStatus = args.status ?? first;
	assertStatus(db, team.id, requestedStatus);
	// A request is never closed: declining is how it closes.
	if (args.intake && isClosedStatus(db, team.id, requestedStatus)) {
		throw new MutationRejected("invalid", "A request cannot start closed");
	}
	assertAssignable(db, args.assigneeId);
	assertProjectLive(db, args.projectId);
	assertCycle(db, team.id, args.cycleId);
	assertParent(db, args.id, args.parentId);
	const requested = [...new Set(args.labelIds)];
	for (const labelId of requested) {
		if (!findLiveLabel(db, labelId)) throw new MutationRejected("not_found", "Label not found");
	}

	// What an agent proposes, the issue is made without; the proposals go on it once it exists.
	const held: ProposedChange[] = [];
	const hold = (change: ProposedChange) => {
		if (!proposesChange(db, actor.member, change, team.id)) return false;
		held.push(change);
		return true;
	};
	const status =
		requestedStatus !== first && hold({ type: "status", to: requestedStatus })
			? first
			: requestedStatus;
	const priority =
		args.priority !== 0 && hold({ type: "priority", to: args.priority }) ? 0 : args.priority;
	const assigneeId =
		args.assigneeId !== null && hold({ type: "assignee", to: args.assigneeId })
			? null
			: args.assigneeId;
	const projectId =
		args.projectId !== null && hold({ type: "project", to: args.projectId })
			? null
			: args.projectId;
	const labelIds = requested.filter((labelId) => !hold({ type: "label", labelId, added: true }));

	const number = team.issueCounter + 1;
	db.update(schema.teams).set({ issueCounter: number }).where(eq(schema.teams.id, team.id)).run();

	const row: schema.IssueRow = {
		...args,
		status,
		priority,
		assigneeId,
		projectId,
		labelIds,
		number,
		creatorId: actor.member.userId,
		intake: args.intake ?? false,
		version: changes.nextVersion,
		// Fields without a stamp were last written at creation, which every client has seen.
		fieldStamps: {},
		createdAt,
		updatedAt: changes.now,
		archivedAt: null,
		deletedAt: null,
	};
	db.insert(schema.issues).values(row).run();
	indexIssue(db, row.id);
	changes.put("issue", toReplicaIssue(row, isOutboundExcluded(db, row.id)));
	changes.events.push({ type: "issue.created", issue: row });
	for (const change of held) propose(db, changes, row, actor.member.userId, change);
}

/**
 * Field-level optimistic concurrency: each field in the patch is applied unless another client
 * wrote that field after `baseVersion`. A client's own earlier writes never conflict with its
 * later ones, so rapid successive edits from one tab all land. If every field conflicts, the
 * whole mutation is rejected. The fields an agent proposes become proposals instead.
 */
function updateIssue(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"issue.update">,
	proposedBy: string | null = null,
	history?: ActivityRecording,
) {
	const issue = findLiveIssue(db, args.id);
	if (!issue) throw new MutationRejected("not_found", "Issue not found");
	// A request is never closed, by anyone or any proposal: a person declines it instead.
	if (
		issue.intake &&
		args.patch.status !== undefined &&
		isClosedStatus(db, issue.teamId, args.patch.status)
	) {
		throw new MutationRejected("invalid", "Accept or decline a request first");
	}
	if (args.patch.assigneeId !== undefined) assertAssignable(db, args.patch.assigneeId);
	if (args.patch.projectId !== undefined) assertProjectLive(db, args.patch.projectId);
	// An issue may keep a completed cycle it is already in.
	if (args.patch.cycleId !== undefined && args.patch.cycleId !== issue.cycleId) {
		assertCycle(db, issue.teamId, args.patch.cycleId);
	}
	if (args.patch.parentId !== undefined) assertParent(db, issue.id, args.patch.parentId);
	if (args.patch.status !== undefined) assertStatus(db, issue.teamId, args.patch.status);

	const patch: IssuePatch = {};
	for (const [field, value] of Object.entries(args.patch) as [keyof IssuePatch, never][]) {
		const change = proposedChange(field, value);
		if (change && proposesChange(db, actor.member, change, issue.teamId)) {
			propose(db, changes, issue, actor.member.userId, change);
			if (history && "candidates" in history) history = undefined;
		} else {
			patch[field] = value;
		}
	}

	const version = changes.nextVersion;
	const accepted: Partial<schema.IssueRow> = {};
	const stamps = { ...issue.fieldStamps };
	let conflicted = false;

	for (const [field, value] of Object.entries(patch) as [keyof IssuePatch, never][]) {
		const stamp = issue.fieldStamps[field];
		if (stamp && stamp.version > args.baseVersion && stamp.clientId !== actor.clientId) {
			conflicted = true;
			continue;
		}
		if (issue[field] === value) continue;
		accepted[field] = value;
		stamps[field] = { version, clientId: actor.clientId };
	}

	if (Object.keys(accepted).length === 0) {
		if (conflicted) {
			throw new MutationRejected("conflict", "Another client changed these fields first");
		}
		return;
	}

	// Reopening an archived issue restores it: an open issue is never archived.
	const restored =
		issue.archivedAt !== null &&
		accepted.status !== undefined &&
		!isClosedStatus(db, issue.teamId, accepted.status);
	const row = db
		.update(schema.issues)
		.set({
			...accepted,
			...(restored ? { archivedAt: null } : {}),
			fieldStamps: stamps,
			version,
			updatedAt: changes.now,
		})
		.where(eq(schema.issues.id, issue.id))
		.returning()
		.get();
	if (row) {
		changes.put("issue", toReplicaIssue(row, isOutboundExcluded(db, row.id)));
		syncArchive(db, changes, issue, row);
		const event = { type: "issue.updated", issue: row, previous: issue } as const;
		changes.events.push(event);
		if (
			history &&
			"candidates" in history &&
			(issue.archivedAt !== null ||
				ruleHearsIssueUpdate(db, event) ||
				queuesIssueUpdate(db, actor.member, event))
		) {
			history = undefined;
		}
	}
	if (accepted.title !== undefined || accepted.description !== undefined) {
		indexIssue(db, issue.id);
	}
	// After the issue's own op, so the issue's version stays the version that wrote it.
	for (const change of issueChanges(issue, accepted)) {
		recordActivity(
			db,
			changes,
			issue,
			actor.member.userId,
			change,
			proposedBy,
			null,
			issue.archivedAt === null && isIssueUndoChange(change) ? history : undefined,
		);
	}
	if (restored) {
		const change = { type: "archived", archived: false } as const;
		recordActivity(db, changes, issue, actor.member.userId, change, proposedBy);
	}
	return row && { before: issue, after: row };
}

function undoActivity(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"activity.undo">,
) {
	const issue = findLiveIssue(db, args.issueId);
	if (!issue) throw new MutationRejected("not_found", "Issue not found");
	if (issue.archivedAt !== null) {
		throw new MutationRejected(
			"invalid",
			"Restore the issue from the archive before undoing an edit",
		);
	}
	const activity = db
		.select()
		.from(schema.activities)
		.where(and(eq(schema.activities.id, args.activityId), eq(schema.activities.issueId, issue.id)))
		.get();
	if (!activity || !directUndo(activity)) {
		throw new MutationRejected("not_found", "This activity cannot be undone");
	}
	const field = activity.change.type;
	const journal = undoJournal(db, issue.id, activity);
	if (!journal || undoExpired(activity, journal, changes.now)) {
		throw new MutationRejected("invalid", "The time to undo this edit has expired");
	}
	const before = journal.edit[field]?.before;
	if (before === undefined)
		throw new MutationRejected("not_found", "This activity cannot be undone");
	if (!undoStampMatches(issue, field, journal.edit.version, journal.clientId)) {
		throw new MutationRejected("conflict", `The ${field} changed after this edit`);
	}
	const patch = { [field]: before };
	updateIssue(db, changes, actor, { id: issue.id, baseVersion: issue.version, patch }, null, {
		undoOfActivityId: activity.id,
	});
}

type DirectUndoActivity = schema.ActivityRow & {
	change: Extract<ActivityChange, { type: IssueUndoField }>;
	undo: Extract<schema.ActivityUndo, { mutationId: string }>;
};

function directUndo(activity: schema.ActivityRow): activity is DirectUndoActivity {
	return !!activity.undo && "mutationId" in activity.undo && isIssueUndoChange(activity.change);
}

function undoJournal(
	db: Db,
	issueId: string,
	activity: schema.ActivityRow & {
		undo: Extract<schema.ActivityUndo, { mutationId: string }>;
	},
) {
	return db
		.select({
			edit: schema.agentIssueEdits.edit,
			clientId: schema.appliedMutations.clientId,
			at: schema.appliedMutations.at,
		})
		.from(schema.agentIssueEdits)
		.innerJoin(
			schema.appliedMutations,
			eq(schema.appliedMutations.id, schema.agentIssueEdits.mutationId),
		)
		.where(
			and(
				eq(schema.agentIssueEdits.mutationId, activity.undo.mutationId),
				eq(schema.agentIssueEdits.issueId, issueId),
				eq(schema.agentIssueEdits.agentMemberId, activity.actorId),
			),
		)
		.get();
}

function undoExpired(
	activity: schema.ActivityRow & { undo: Extract<schema.ActivityUndo, { mutationId: string }> },
	journal: ReturnType<typeof undoJournal>,
	now: number,
): boolean {
	return !journal || now >= Math.min(activity.undo.until, journal.at + MUTATION_ID_RETENTION_MS);
}

function undoStampMatches(
	issue: schema.IssueRow,
	field: IssueUndoField,
	version: number,
	clientId: string,
): boolean {
	const stamp = issue.fieldStamps[field];
	return stamp?.version === version && stamp.clientId === clientId;
}

function undoBatch(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"activity.undoBatch">,
) {
	const issue = findLiveIssue(db, args.issueId);
	if (!issue) throw new MutationRejected("not_found", "Issue not found");
	if (issue.archivedAt !== null)
		throw new MutationRejected(
			"invalid",
			"Restore the issue from the archive before undoing an edit",
		);
	const selected: {
		activity: DirectUndoActivity;
		journal: NonNullable<ReturnType<typeof undoJournal>> | undefined;
	}[] = [];
	let agentId: string | undefined;
	for (const id of args.activityIds) {
		const activity = db
			.select()
			.from(schema.activities)
			.where(and(eq(schema.activities.id, id), eq(schema.activities.issueId, issue.id)))
			.get();
		if (!activity || !directUndo(activity))
			throw new MutationRejected("not_found", "This activity cannot be undone");
		if (agentId !== undefined && agentId !== activity.actorId)
			throw new MutationRejected("invalid", "Select edits from one agent");
		agentId = activity.actorId;
		selected.push({ activity, journal: undoJournal(db, issue.id, activity) });
	}
	const fields: Extract<ActivityChange, { type: "undoBatch" }>["fields"] = {};
	const restoredIds: string[] = [];
	let patch: IssuePatch = {};
	for (const field of ISSUE_UNDO_FIELDS) {
		const rows = selected.filter(({ activity }) => activity.change.type === field);
		if (!rows.length) continue;
		if (
			rows.some(
				({ activity, journal }) =>
					!journal?.edit[field] || undoExpired(activity, journal, changes.now),
			)
		) {
			fields[field] = "expired";
			continue;
		}
		rows.sort((a, b) => (b.journal?.edit.version ?? 0) - (a.journal?.edit.version ?? 0));
		const newest = rows[0];
		let linked =
			!!newest?.journal &&
			undoStampMatches(issue, field, newest.journal.edit.version, newest.journal.clientId);
		for (let i = 0; i + 1 < rows.length; i++) {
			const newer = rows[i]?.journal;
			const older = rows[i + 1]?.journal;
			const previous = newer?.edit[field]?.previousStamp;
			if (
				!older ||
				(newer?.edit.version ?? 0) <= older.edit.version ||
				!previous ||
				previous.version !== older.edit.version ||
				previous.clientId !== older.clientId
			)
				linked = false;
		}
		if (!linked) {
			fields[field] = "stale";
			continue;
		}
		const oldest = rows[rows.length - 1];
		const before = oldest?.journal?.edit[field]?.before;
		if (before === undefined) {
			fields[field] = "expired";
			continue;
		}
		if (issue[field] === before) {
			fields[field] = "unchanged";
			continue;
		}
		patch = { ...patch, [field]: before };
		fields[field] = "restored";
		restoredIds.push(...rows.map(({ activity }) => activity.id));
	}
	if (!restoredIds.length) {
		const expired = ISSUE_UNDO_FIELDS.filter((field) => fields[field] === "expired");
		const stale = ISSUE_UNDO_FIELDS.filter((field) => fields[field] === "stale");
		const messages: string[] = [];
		if (expired.length)
			messages.push(`The time to undo the ${expired.join(" and ")} edits has expired`);
		if (stale.length)
			messages.push(`The selected ${stale.join(" and ")} history changed or has a gap`);
		if (messages.length)
			throw new MutationRejected(expired.length ? "invalid" : "conflict", messages.join(". "));
		throw new MutationRejected("invalid", "The selected edits would not change the issue");
	}
	updateIssue(db, changes, actor, { id: issue.id, baseVersion: issue.version, patch }, null, {
		standalone: true,
	});
	recordActivity(
		db,
		changes,
		issue,
		actor.member.userId,
		{ type: "undoBatch", activityIds: restoredIds, fields },
		null,
		null,
		{ standalone: true },
	);
}

/**
 * Archives a closed issue, taking it out of lists while search, history and progress keep it, or
 * restores an archived one. Asking for what the issue already is changes nothing.
 */
function archiveIssue(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"issue.archive">,
) {
	const issue = findLiveIssue(db, args.id);
	if (!issue) throw new MutationRejected("not_found", "Issue not found");
	if ((issue.archivedAt !== null) === args.archived) return;
	if (args.archived && issue.intake) {
		throw new MutationRejected("invalid", "Accept or decline the request before archiving it");
	}
	if (args.archived && !isClosedStatus(db, issue.teamId, issue.status)) {
		throw new MutationRejected("invalid", "Only a completed or canceled issue can be archived");
	}
	const row = db
		.update(schema.issues)
		.set({
			archivedAt: args.archived ? changes.now : null,
			version: changes.nextVersion,
			updatedAt: changes.now,
		})
		.where(eq(schema.issues.id, issue.id))
		.returning()
		.get();
	if (row) {
		changes.put("issue", toReplicaIssue(row, isOutboundExcluded(db, row.id)));
		syncArchive(db, changes, issue, row);
		changes.events.push({ type: "issue.updated", issue: row, previous: issue });
	}
	const change = { type: "archived", archived: args.archived } as const;
	recordActivity(db, changes, issue, actor.member.userId, change);
}

/**
 * Takes a request out of intake into its team's workflow, in its status or the open one named.
 * Deciding on what is no longer a request is a conflict, so whoever decided second hears that
 * someone else did; a retried mutation id is answered before that, as applied.
 */
function acceptIssue(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"issue.accept">,
	proposedBy: string | null = null,
) {
	const issue = findLiveIssue(db, args.id);
	if (!issue) throw new MutationRejected("not_found", "Issue not found");
	if (!issue.intake) throw alreadyDecided();
	if (args.status !== undefined) {
		assertStatus(db, issue.teamId, args.status);
		if (isClosedStatus(db, issue.teamId, args.status)) {
			throw new MutationRejected("invalid", "Decline a request to close it");
		}
	}
	// Only people decide on requests: an agent's decision waits for one, as a proposal.
	if (actor.member.role === "agent") {
		const status = args.status ?? null;
		const change = { type: "intake", accepted: true, status, reply: null } as const;
		propose(db, changes, issue, actor.member.userId, change);
		return;
	}
	leaveIntake(db, changes, actor, issue, args.status ?? issue.status, true, proposedBy);
	noteDecision(db, issue.id, true, null);
}

/**
 * Takes a request out of intake into its team's first canceled status, after the reply, if any,
 * is posted as the person declining. Declining what is no longer a request is a conflict, which
 * keeps the reply from being lost unseen.
 */
function declineIssue(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"issue.decline">,
	proposedBy: string | null = null,
	noticeReply = args.reply?.body ?? null,
) {
	const issue = findLiveIssue(db, args.id);
	if (!issue) throw new MutationRejected("not_found", "Issue not found");
	if (!issue.intake) throw alreadyDecided();
	const canceled = teamStatuses(db, issue.teamId).find(
		(status) => status.removedAt === null && status.category === "canceled",
	);
	if (!canceled) {
		throw new MutationRejected("invalid", "The team has no canceled status to decline into");
	}
	// An agent's decline, with the reply it drafted, waits for a person to make it theirs.
	if (actor.member.role === "agent") {
		const reply = args.reply?.body ?? null;
		const change = { type: "intake", accepted: false, status: null, reply } as const;
		propose(db, changes, issue, actor.member.userId, change);
		return;
	}
	if (args.reply) {
		createComment(db, changes, actor, { ...args.reply, issueId: issue.id });
	}
	leaveIntake(db, changes, actor, issue, canceled.key, false, proposedBy);
	noteDecision(db, issue.id, false, noticeReply);
}

function alreadyDecided() {
	return new MutationRejected("conflict", "Someone already decided on this request");
}

function leaveIntake(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	issue: schema.IssueRow,
	status: string,
	accepted: boolean,
	proposedBy: string | null,
) {
	const version = changes.nextVersion;
	const moves = status !== issue.status;
	// The status is stamped like any change to it, so an offline edit made before conflicts.
	const fieldStamps = moves
		? { ...issue.fieldStamps, status: { version, clientId: actor.clientId } }
		: issue.fieldStamps;
	const row = db
		.update(schema.issues)
		.set({ intake: false, status, fieldStamps, version, updatedAt: changes.now })
		.where(eq(schema.issues.id, issue.id))
		.returning()
		.get();
	if (row) {
		changes.put("issue", toReplicaIssue(row, isOutboundExcluded(db, row.id)));
		changes.events.push({ type: "issue.updated", issue: row, previous: issue });
	}
	const actorId = actor.member.userId;
	recordActivity(db, changes, issue, actorId, { type: "intake", accepted }, proposedBy);
	if (moves) {
		const change = { type: "status", from: issue.status, to: status } as const;
		recordActivity(db, changes, issue, actorId, change, proposedBy);
	}
	settleIntakeProposals(db, changes, issue.id, actorId);
}

type IssuePatch = MutationArgs<"issue.update">["patch"];

/**
 * A patch field as a proposal. Manual ordering is never proposed, and neither are the parent,
 * cycle, dates and estimates: they are planning, which people correct by editing, not a decision
 * about the work.
 */
function proposedChange(field: keyof IssuePatch, value: never): ProposedChange | null {
	switch (field) {
		case "title":
			return { type: "title", to: value };
		case "description":
			return { type: "description", to: value };
		case "status":
			return { type: "status", to: value };
		case "priority":
			return { type: "priority", to: value };
		case "assigneeId":
			return { type: "assignee", to: value };
		case "projectId":
			return { type: "project", to: value };
		case "cycleId":
		case "parentId":
		case "startDate":
		case "dueDate":
		case "estimate":
		case "sortOrder":
			return null;
	}
}

/** What a patch changed, as history. Manual ordering is not history. */
function issueChanges(before: schema.IssueRow, patch: Partial<schema.IssueRow>): ActivityChange[] {
	const changes: ActivityChange[] = [];
	if (patch.status !== undefined) {
		changes.push({ type: "status", from: before.status, to: patch.status });
	}
	if (patch.priority !== undefined) {
		changes.push({ type: "priority", from: before.priority, to: patch.priority });
	}
	if (patch.assigneeId !== undefined) {
		changes.push({ type: "assignee", from: before.assigneeId, to: patch.assigneeId });
	}
	if (patch.projectId !== undefined) {
		changes.push({ type: "project", from: before.projectId, to: patch.projectId });
	}
	if (patch.cycleId !== undefined) {
		changes.push({ type: "cycle", from: before.cycleId, to: patch.cycleId });
	}
	if (patch.parentId !== undefined) {
		changes.push({ type: "parent", from: before.parentId, to: patch.parentId });
	}
	if (patch.startDate !== undefined) {
		changes.push({ type: "startDate", from: before.startDate, to: patch.startDate });
	}
	if (patch.dueDate !== undefined) {
		changes.push({ type: "dueDate", from: before.dueDate, to: patch.dueDate });
	}
	if (patch.estimate !== undefined) {
		changes.push({ type: "estimate", from: before.estimate, to: patch.estimate });
	}
	if (patch.title !== undefined)
		changes.push({ type: "title", from: before.title, to: patch.title });
	if (patch.description !== undefined) changes.push({ type: "description" });
	return changes;
}

/**
 * The issue's comments and history go with it. Their rows stay, like the issue's, but clients are
 * told to drop them, since a snapshot leaves out everything that belongs to a deleted issue.
 */
function deleteIssue(db: Db, changes: ChangeSet, args: MutationArgs<"issue.delete">) {
	const issue = findLiveIssue(db, args.id);
	if (!issue) throw new MutationRejected("not_found", "Issue not found");
	forgetRequester(db, issue.id);

	// Its sub-issues stay, as top-level issues: one op each, before the issue's own delete op.
	// Like deleting a project, this writes no history.
	const children = db
		.select()
		.from(schema.issues)
		.where(and(isNull(schema.issues.deletedAt), eq(schema.issues.parentId, issue.id)))
		.all();
	for (const child of children) {
		const row = db
			.update(schema.issues)
			.set({ parentId: null, version: changes.nextVersion, updatedAt: changes.now })
			.where(eq(schema.issues.id, child.id))
			.returning()
			.get();
		if (row) {
			changes.put("issue", toReplicaIssue(row, isOutboundExcluded(db, row.id)));
			changes.events.push({ type: "issue.updated", issue: row, previous: child });
		}
	}

	// Its relations go, leaving the other issues' history as it is.
	const linked = or(
		eq(schema.relations.issueId, issue.id),
		eq(schema.relations.relatedIssueId, issue.id),
	);
	const relations = db.select().from(schema.relations).where(linked).all();
	db.delete(schema.relations).where(linked).run();
	for (const relation of relations) {
		changes.delete("relation", relation.id);
		// An issue this one blocked is now unblocked, which a trigger should hear.
		changes.events.push({ type: "relation.deleted", relation });
	}

	const comments = db
		.select({ id: schema.comments.id })
		.from(schema.comments)
		.where(and(eq(schema.comments.issueId, issue.id), isNull(schema.comments.deletedAt)))
		.all();
	for (const comment of comments) changes.delete("comment", comment.id);
	const activities = db
		.select({ id: schema.activities.id })
		.from(schema.activities)
		.where(eq(schema.activities.issueId, issue.id))
		.all();
	for (const activity of activities) changes.delete("activity", activity.id);
	for (const proposal of openProposals(db, issue.id)) changes.delete("proposal", proposal.id);

	db.update(schema.issues)
		.set({ deletedAt: changes.now, version: changes.nextVersion, updatedAt: changes.now })
		.where(eq(schema.issues.id, issue.id))
		.run();
	unindexIssue(db, issue.id);
	changes.delete("issue", issue.id);
	changes.events.push({ type: "issue.deleted", issue });
}

/** Labels are sets, so adding one that is already there, or removing one that is not, is a no-op. */
function addLabel(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"issue.addLabel">,
	proposedBy: string | null = null,
) {
	const issue = findLiveIssue(db, args.id);
	if (!issue) throw new MutationRejected("not_found", "Issue not found");
	if (!findLiveLabel(db, args.labelId)) throw new MutationRejected("not_found", "Label not found");
	const change: ProposedChange = { type: "label", labelId: args.labelId, added: true };
	if (proposesChange(db, actor.member, change, issue.teamId)) {
		propose(db, changes, issue, actor.member.userId, change);
		return;
	}
	if (issue.labelIds.includes(args.labelId)) return;
	if (issue.labelIds.length >= MAX_LABELS_PER_ISSUE) {
		throw new MutationRejected(
			"invalid",
			`An issue can have at most ${MAX_LABELS_PER_ISSUE} labels`,
		);
	}
	writeIssueLabels(db, changes, issue, [...issue.labelIds, args.labelId]);
	recordActivity(db, changes, issue, actor.member.userId, change, proposedBy);
}

function removeLabel(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"issue.removeLabel">,
	proposedBy: string | null = null,
) {
	const issue = findLiveIssue(db, args.id);
	if (!issue) throw new MutationRejected("not_found", "Issue not found");
	const change: ProposedChange = { type: "label", labelId: args.labelId, added: false };
	if (proposesChange(db, actor.member, change, issue.teamId)) {
		propose(db, changes, issue, actor.member.userId, change);
		return;
	}
	if (!issue.labelIds.includes(args.labelId)) return;
	writeIssueLabels(
		db,
		changes,
		issue,
		issue.labelIds.filter((id) => id !== args.labelId),
	);
	recordActivity(db, changes, issue, actor.member.userId, change, proposedBy);
}

function writeIssueLabels(db: Db, changes: ChangeSet, issue: schema.IssueRow, labelIds: string[]) {
	const row = db
		.update(schema.issues)
		.set({ labelIds, version: changes.nextVersion, updatedAt: changes.now })
		.where(eq(schema.issues.id, issue.id))
		.returning()
		.get();
	if (row) {
		changes.put("issue", toReplicaIssue(row, isOutboundExcluded(db, row.id)));
		changes.events.push({ type: "issue.updated", issue: row, previous: issue });
	}
}

function createLabel(db: Db, changes: ChangeSet, args: MutationArgs<"label.create">) {
	if (db.select().from(schema.labels).where(eq(schema.labels.id, args.id)).get()) {
		throw new MutationRejected("invalid", "Label id already exists");
	}
	assertLabelNameFree(db, args.name);

	const row: schema.LabelRow = {
		...args,
		createdAt: changes.now,
		updatedAt: changes.now,
		deletedAt: null,
	};
	db.insert(schema.labels).values(row).run();
	changes.put("label", toLabel(row));
}

function updateLabel(db: Db, changes: ChangeSet, args: MutationArgs<"label.update">) {
	const label = findLiveLabel(db, args.id);
	if (!label) throw new MutationRejected("not_found", "Label not found");
	if (args.patch.name !== undefined) assertLabelNameFree(db, args.patch.name, label.id);

	const row = db
		.update(schema.labels)
		.set({ ...args.patch, updatedAt: changes.now })
		.where(eq(schema.labels.id, label.id))
		.returning()
		.get();
	if (row) changes.put("label", toLabel(row));
}

/**
 * Removes the label from every issue and template that has it, then deletes it. Admins only: it
 * is wide.
 */
function deleteLabel(db: Db, changes: ChangeSet, actor: Actor, args: MutationArgs<"label.delete">) {
	requireAdmin(actor, "Only workspace admins can delete labels");
	const label = findLiveLabel(db, args.id);
	if (!label) throw new MutationRejected("not_found", "Label not found");

	const labeled = db
		.select()
		.from(schema.issues)
		.where(
			and(
				isNull(schema.issues.deletedAt),
				sql`exists (select 1 from json_each(${schema.issues.labelIds}) where value = ${label.id})`,
			),
		)
		.all();
	for (const issue of labeled) {
		writeIssueLabels(
			db,
			changes,
			issue,
			issue.labelIds.filter((id) => id !== label.id),
		);
	}

	dropTemplateLabel(db, changes, label.id);

	db.update(schema.labels)
		.set({ deletedAt: changes.now, updatedAt: changes.now })
		.where(eq(schema.labels.id, label.id))
		.run();
	changes.delete("label", label.id);
}

function createProject(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"project.create">,
) {
	requirePerson(actor, "Agents cannot create projects");
	if (db.select().from(schema.projects).where(eq(schema.projects.id, args.id)).get()) {
		throw new MutationRejected("invalid", "Project id already exists");
	}
	assertLead(db, args.leadId);

	const row: schema.ProjectRow = {
		...args,
		createdAt: changes.now,
		updatedAt: changes.now,
		deletedAt: null,
	};
	db.insert(schema.projects).values(row).run();
	changes.put("project", toProject(row));
}

function updateProject(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"project.update">,
) {
	requirePerson(actor, "Agents cannot change projects");
	const project = findLiveProject(db, args.id);
	if (!project) throw new MutationRejected("not_found", "Project not found");
	if (args.patch.leadId !== undefined) assertLead(db, args.patch.leadId);

	const changed = (Object.entries(args.patch) as [keyof typeof args.patch, unknown][]).some(
		([field, value]) => project[field] !== value,
	);
	if (!changed) return;
	const row = db
		.update(schema.projects)
		.set({ ...args.patch, updatedAt: changes.now })
		.where(eq(schema.projects.id, project.id))
		.returning()
		.get();
	if (row) changes.put("project", toProject(row));
}

/** Takes the project off every issue in it, then deletes it. Admins only: it is wide. */
function deleteProject(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"project.delete">,
) {
	requireAdmin(actor, "Only workspace admins can delete projects");
	const project = findLiveProject(db, args.id);
	if (!project) throw new MutationRejected("not_found", "Project not found");

	const members = db
		.select()
		.from(schema.issues)
		.where(and(isNull(schema.issues.deletedAt), eq(schema.issues.projectId, project.id)))
		.all();
	for (const issue of members) {
		const row = db
			.update(schema.issues)
			.set({ projectId: null, version: changes.nextVersion, updatedAt: changes.now })
			.where(eq(schema.issues.id, issue.id))
			.returning()
			.get();
		if (row) {
			changes.put("issue", toReplicaIssue(row, isOutboundExcluded(db, row.id)));
			changes.events.push({ type: "issue.updated", issue: row, previous: issue });
		}
	}

	// Its updates go with it, ahead of the project's own delete op.
	const updates = db
		.select()
		.from(schema.projectUpdates)
		.where(
			and(eq(schema.projectUpdates.projectId, project.id), isNull(schema.projectUpdates.deletedAt)),
		)
		.all();
	if (updates.length > 0) {
		db.update(schema.projectUpdates)
			.set({ deletedAt: changes.now, updatedAt: changes.now })
			.where(
				and(
					eq(schema.projectUpdates.projectId, project.id),
					isNull(schema.projectUpdates.deletedAt),
				),
			)
			.run();
		for (const update of updates) changes.delete("projectUpdate", update.id);
	}

	db.update(schema.projects)
		.set({ deletedAt: changes.now, updatedAt: changes.now })
		.where(eq(schema.projects.id, project.id))
		.run();
	changes.delete("project", project.id);
}

/** Any member says how a project is going, agents included: it changes nothing but the record. */
function createProjectUpdate(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"projectUpdate.create">,
) {
	const project = findLiveProject(db, args.projectId);
	if (!project) throw new MutationRejected("not_found", "Project not found");
	if (db.select().from(schema.projectUpdates).where(eq(schema.projectUpdates.id, args.id)).get()) {
		throw new MutationRejected("invalid", "Project update id already exists");
	}

	const row: schema.ProjectUpdateRow = {
		...args,
		authorId: actor.member.userId,
		createdAt: importedTime(actor, changes, args.createdAt),
		updatedAt: changes.now,
		deletedAt: null,
	};
	db.insert(schema.projectUpdates).values(row).run();
	changes.put("projectUpdate", toProjectUpdate(row));
	changes.events.push({ type: "project_update.created", update: row, project });
}

/** An update says what its author thought, so only they change it, as with a comment. */
function updateProjectUpdate(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"projectUpdate.update">,
) {
	const found = findLiveProjectUpdate(db, args.id);
	if (!found) throw new MutationRejected("not_found", "Project update not found");
	const { update, project } = found;
	if (update.authorId !== actor.member.userId) {
		throw new MutationRejected("forbidden", "Only the author can edit a project update");
	}
	const changed = (Object.entries(args.patch) as [keyof typeof args.patch, unknown][]).some(
		([field, value]) => update[field] !== value,
	);
	if (!changed) return;

	const row = db
		.update(schema.projectUpdates)
		.set({ ...args.patch, updatedAt: changes.now })
		.where(eq(schema.projectUpdates.id, update.id))
		.returning()
		.get();
	if (row) {
		changes.put("projectUpdate", toProjectUpdate(row));
		changes.events.push({ type: "project_update.updated", update: row, project });
	}
}

/** The author takes an update back; admins can too, for moderation. */
function deleteProjectUpdate(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"projectUpdate.delete">,
) {
	const found = findLiveProjectUpdate(db, args.id);
	if (!found) throw new MutationRejected("not_found", "Project update not found");
	const { update, project } = found;
	if (update.authorId !== actor.member.userId) {
		requireAdmin(actor, "Only the author or an admin can delete a project update");
	}

	db.update(schema.projectUpdates)
		.set({ deletedAt: changes.now, updatedAt: changes.now })
		.where(eq(schema.projectUpdates.id, update.id))
		.run();
	changes.delete("projectUpdate", update.id);
	changes.events.push({ type: "project_update.deleted", update, project });
}

/** Any member names a cycle. The server makes, dates and completes them. */
function updateCycle(db: Db, changes: ChangeSet, args: MutationArgs<"cycle.update">) {
	const cycle = db.select().from(schema.cycles).where(eq(schema.cycles.id, args.id)).get();
	if (!cycle) throw new MutationRejected("not_found", "Cycle not found");
	const row = db
		.update(schema.cycles)
		.set({ ...args.patch, updatedAt: changes.now })
		.where(eq(schema.cycles.id, cycle.id))
		.returning()
		.get();
	if (row) changes.put("cycle", toCycle(row));
}

/** Compare the submitted intent on retries, even when the answer was not authorized. */
function submittedRouting(routing: schema.CommentRow["routing"]) {
	if (!routing?.rejected_ack_of) return routing;
	const { rejected_ack_of, ...rest } = routing;
	return { ...rest, ack_of: rejected_ack_of };
}

/** The active members' names, for the refusal that says who a recipient could be. */
function memberNames(db: Db): string {
	return db
		.select({ name: schema.members.name })
		.from(schema.members)
		.where(isNull(schema.members.removedAt))
		.all()
		.map((row) => row.name)
		.sort()
		.join(", ");
}

/**
 * A waiting recipient as written — the member's id, email or exact name, case aside — becomes
 * the member's id, which is what a stored comment keeps. An unknown or ambiguous entry is
 * refused with the names that work.
 */
function resolveWaitingRecipient(db: Db, entry: string): string {
	if (activeMember(db, entry)) return entry;
	const active = isNull(schema.members.removedAt);
	// The exact spelling first, then the comparison without case: SQLite's lower() folds only
	// ASCII, so "Özge" written exactly would never meet its fold, and an exact spelling is the
	// stronger sign when a folded one would reach more than one member.
	const folded = entry.toLowerCase();
	let ambiguous = false;
	for (const condition of [
		or(eq(schema.members.email, entry), eq(schema.members.name, entry)),
		or(
			sql`lower(${schema.members.email}) = ${folded}`,
			sql`lower(${schema.members.name}) = ${folded}`,
		),
	]) {
		// or(), never a raw sql part inside and(): that is not bracketed, so without it the
		// removed check would reach only the first half.
		const matches = db.select().from(schema.members).where(and(active, condition)).all();
		if (matches.length === 1) return matches[0]?.userId ?? entry;
		if (matches.length > 1) {
			ambiguous = true;
			break;
		}
	}
	if (ambiguous) {
		throw new MutationRejected(
			"invalid",
			`'${entry}' names more than one member; use the member's id or email. The members are: ${memberNames(db)}`,
		);
	}
	throw new MutationRejected(
		"invalid",
		`Unknown waiting recipient '${entry}'. The members are: ${memberNames(db)}`,
	);
}

function createComment(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"comment.create">,
) {
	if (!findLiveIssue(db, args.issueId)) throw new MutationRejected("not_found", "Issue not found");
	// Recipients come as ids, emails or exact names; what is stored is always ids. Resolving before
	// the idempotency comparison keeps a retry in the recipient's own spelling equal to the first
	// try, and two spellings of one member collapse here as the input's duplicates did in the schema.
	let inputRouting: schema.CommentRow["routing"] = args.routing ?? null;
	if (inputRouting) {
		const resolved = inputRouting.waiting_on.map((entry) => resolveWaitingRecipient(db, entry));
		inputRouting = { ...inputRouting, waiting_on: [...new Set(resolved)].sort() };
	}
	const existing = db.select().from(schema.comments).where(eq(schema.comments.id, args.id)).get();
	if (existing) {
		if (args.idempotencyFingerprint === undefined) {
			throw new MutationRejected("invalid", "Comment id already exists");
		}
		if (
			existing.deletedAt === null &&
			existing.authorId === actor.member.userId &&
			existing.issueId === args.issueId &&
			existing.idempotencyFingerprint === args.idempotencyFingerprint &&
			JSON.stringify(submittedRouting(existing.routing)) === JSON.stringify(inputRouting) &&
			existing.body === args.body
		)
			return;
		throw new MutationRejected(
			"invalid",
			"This comment idempotency key already names a different or deleted comment.",
		);
	}

	let routing = inputRouting;
	if (routing) {
		const targetId = routing.ack_of ?? routing.supersedes;
		if (targetId) {
			const target = findLiveComment(db, targetId);
			if (!target?.routing?.requires_reply || !isOpenRequest(db, targetId)) {
				throw new MutationRejected("invalid", "An open request in this workspace is required");
			}
			if (
				routing.outcome &&
				!(DECIDABLE_REQUEST_TYPES as readonly string[]).includes(target.routing.type)
			) {
				throw new MutationRejected(
					"invalid",
					"An outcome answers a question, decision or review request",
				);
			}
			if (routing.ack_of && !target.routing.waiting_on.includes(actor.member.userId)) {
				// Keep the comment, but never emit a valid answer reference for this attempt.
				const { ack_of, ...rest } = routing;
				routing = { ...rest, rejected_ack_of: ack_of };
			}
			if (routing.supersedes && target.authorId !== actor.member.userId) {
				throw new MutationRejected("forbidden", "Only the author can replace a request");
			}
		}
	}
	// Only a comment written now says how: an import's `createdAt` marks someone else's text.
	const via = args.createdAt === undefined ? (actor.via ?? null) : null;
	const row: schema.CommentRow = {
		...args,
		via,
		closedAt: null,
		routing,
		idempotencyFingerprint: args.idempotencyFingerprint ?? null,
		authorId: actor.member.userId,
		createdAt: importedTime(actor, changes, args.createdAt),
		updatedAt: changes.now,
		deletedAt: null,
	};
	db.insert(schema.comments).values(row).run();
	indexComment(db, row);
	changes.put("comment", toComment(row));
	closeRequest(db, changes, routing);
	changes.events.push({ type: "comment.created", comment: row });
}

/** An accepted answer or a replacement closes its request, and replicas hear that it did. */
function closeRequest(db: Db, changes: ChangeSet, routing: schema.CommentRow["routing"]): void {
	const targetId = routing?.ack_of ?? routing?.supersedes;
	if (!targetId) return;
	const target = findLiveComment(db, targetId);
	if (!target || target.closedAt !== null) return;
	const closed = { ...target, closedAt: changes.now };
	db.update(schema.comments)
		.set({ closedAt: closed.closedAt })
		.where(eq(schema.comments.id, targetId))
		.run();
	// Only replicas are told: the request's text did not change. They hold no comments of an
	// archived issue, and get this one as it is now when the issue is restored.
	if (closed.via === "mcp" && findLiveIssue(db, closed.issueId)?.archivedAt === null) {
		changes.put("comment", toComment(closed), { quiet: true });
	}
}

/** Keep one bounded copy of the text before an edit in issue history. */
export const COMMENT_HISTORY_TRUNCATION = "\n\n[… truncated]";
const COMMENT_HISTORY_LIMIT = 20_000;

function historyText(body: string): string {
	if (body.length <= COMMENT_HISTORY_LIMIT) return body;
	let end = COMMENT_HISTORY_LIMIT - COMMENT_HISTORY_TRUNCATION.length;
	const last = body.charCodeAt(end - 1);
	if (last >= 0xd800 && last <= 0xdbff) end--;
	return body.slice(0, end) + COMMENT_HISTORY_TRUNCATION;
}

/** A comment says what its author said, so nobody else can change it, admins included. */
function updateComment(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"comment.update">,
) {
	const comment = findLiveComment(db, args.id);
	if (!comment) throw new MutationRejected("not_found", "Comment not found");
	if (comment.authorId !== actor.member.userId) {
		throw new MutationRejected("forbidden", "Only the author can edit a comment");
	}
	if (comment.body === args.body) return;

	const row = db
		.update(schema.comments)
		.set({ body: args.body, updatedAt: changes.now })
		.where(eq(schema.comments.id, comment.id))
		.returning()
		.get();
	indexComment(db, comment);
	if (row) {
		changes.put("comment", toComment(row));
		changes.events.push({ type: "comment.updated", comment: row, previous: comment });
		const issue = db
			.select()
			.from(schema.issues)
			.where(eq(schema.issues.id, comment.issueId))
			.get();
		if (issue) {
			recordActivity(db, changes, issue, actor.member.userId, {
				type: "comment",
				commentId: comment.id,
				from: historyText(comment.body),
			});
		}
	}
}

/** Admins can delete anyone's comment, for moderation. */
function deleteComment(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"comment.delete">,
) {
	const comment = findLiveComment(db, args.id);
	if (!comment) throw new MutationRejected("not_found", "Comment not found");
	if (comment.authorId !== actor.member.userId) {
		requireAdmin(actor, "Only the author or an admin can delete a comment");
	}

	db.update(schema.comments)
		.set({ deletedAt: changes.now, updatedAt: changes.now })
		.where(eq(schema.comments.id, comment.id))
		.run();
	indexComment(db, comment);
	changes.delete("comment", comment.id);
	changes.events.push({ type: "comment.deleted", comment });
}

/**
 * Relates two live issues, in any teams. Two issues have at most one relation, so a new one
 * between them replaces the one they had, and making the one they have does nothing.
 */
function createRelation(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"relation.create">,
) {
	if (args.issueId === args.relatedIssueId) {
		throw new MutationRejected("invalid", "An issue cannot be related to itself");
	}
	if (!findLiveIssue(db, args.issueId) || !findLiveIssue(db, args.relatedIssueId)) {
		throw new MutationRejected("not_found", "Issue not found");
	}
	if (db.select().from(schema.relations).where(eq(schema.relations.id, args.id)).get()) {
		throw new MutationRejected("invalid", "Relation id already exists");
	}

	const existing = relationBetween(db, args.issueId, args.relatedIssueId);
	if (existing) {
		const same =
			existing.type === args.type && (args.type === "related" || existing.issueId === args.issueId);
		if (same) return;
		removeRelation(db, changes, actor, existing);
	}

	const row: schema.RelationRow = {
		...args,
		creatorId: actor.member.userId,
		createdAt: changes.now,
	};
	db.insert(schema.relations).values(row).run();
	changes.put("relation", toRelation(row));
	changes.events.push({ type: "relation.created", relation: row });
	recordRelation(db, changes, actor, row, true);
}

function deleteRelation(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"relation.delete">,
) {
	const relation = db.select().from(schema.relations).where(eq(schema.relations.id, args.id)).get();
	if (!relation) throw new MutationRejected("not_found", "Relation not found");
	removeRelation(db, changes, actor, relation);
}

function relationBetween(db: Db, a: string, b: string) {
	return db
		.select()
		.from(schema.relations)
		.where(
			or(
				and(eq(schema.relations.issueId, a), eq(schema.relations.relatedIssueId, b)),
				and(eq(schema.relations.issueId, b), eq(schema.relations.relatedIssueId, a)),
			),
		)
		.get();
}

function removeRelation(db: Db, changes: ChangeSet, actor: Actor, relation: schema.RelationRow) {
	db.delete(schema.relations).where(eq(schema.relations.id, relation.id)).run();
	changes.delete("relation", relation.id);
	changes.events.push({ type: "relation.deleted", relation });
	recordRelation(db, changes, actor, relation, false);
}

/** Writes a relation into the history of both its issues, each from its own side. */
function recordRelation(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	relation: schema.RelationRow,
	added: boolean,
) {
	for (const issueId of [relation.issueId, relation.relatedIssueId]) {
		const issue = findLiveIssue(db, issueId);
		if (!issue) continue;
		const { kind, otherId } = relationFrom(relation, issueId);
		recordActivity(db, changes, issue, actor.member.userId, {
			type: "relation",
			kind,
			issueId: otherId,
			added,
		});
	}
}

/** Sets what an agent proposes instead of making. Its open proposals stay as they are. */
function updateAgent(db: Db, changes: ChangeSet, actor: Actor, args: MutationArgs<"agent.update">) {
	requireAdmin(actor, "Only workspace admins can manage agents");
	const agent = activeMember(db, args.id);
	if (agent?.role !== "agent") throw new MutationRejected("not_found", "Agent not found");
	if (args.patch.proposes === undefined) return;

	// Stored in one order, without repeats, so equal settings compare equal.
	const wanted = new Set(args.patch.proposes);
	const proposes = AGENT_CHANGE_KINDS.filter((kind) => wanted.has(kind));
	if (proposes.join() === agent.proposes.join()) return;
	const row = db
		.update(schema.members)
		.set({ proposes })
		.where(eq(schema.members.userId, agent.userId))
		.returning()
		.get();
	if (row) changes.put("member", toMember(row));
}

/** The most of an agent's name that the line on a reply it drafted shows, so the line always fits. */
const MAX_DISCLOSED_NAME_LENGTH = 80;

/**
 * Makes the proposed change as the person accepting it, through the same handlers as their own
 * edits, with the agent noted in the history. It is made against the issue as it is now:
 * accepting is a decision taken looking at it.
 */
function acceptProposal(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"proposal.accept">,
) {
	requirePerson(actor, "Only people can accept proposals");
	const proposal = findOpenProposal(db, args.id);
	if (!proposal) {
		throw new MutationRejected("not_found", "That proposal was already accepted or dismissed");
	}
	const { change, agentId, issueId } = proposal;
	// Decided first, so making the decision does not dismiss the proposal it comes from.
	if (change.type === "intake") {
		decide(db, changes, proposal, "accepted", actor.member.userId);
		if (change.accepted) {
			const args = { id: issueId, ...(change.status !== null && { status: change.status }) };
			acceptIssue(db, changes, actor, args, agentId);
		} else if (change.reply === null) {
			declineIssue(db, changes, actor, { id: issueId }, agentId);
		} else {
			// Without brackets the name can form no link and no mention, in the comment or in the
			// email, whose text goes through `mentionsAsText`. A name that is a web address still
			// shows as a link in Track: the line keeps every word, so that is accepted.
			const name = Array.from(
				memberName(db, agentId, false)
					?.replace(/[\r\n\p{Zl}\p{Zp}]+/gu, " ")
					.replace(/[\p{Cc}\p{Cf}[\]]/gu, "")
					.trim() ?? "",
			)
				.slice(0, MAX_DISCLOSED_NAME_LENGTH)
				.join("")
				.trim();
			const line = (who: string) =>
				`\n\nDrafted by an AI agent${who ? ` (${who})` : ""} and approved by a team member.`;
			// Track renders the comment as Markdown, so the name is escaped there to read literally;
			// the email shows plain text, where the escapes would show.
			const disclosure = line(name.replace(/[\\*_`<>&~]/g, "\\$&"));
			const notice = line(name);
			const body = cutText(change.reply, MAX_COMMENT_BODY_LENGTH - disclosure.length).trimEnd();
			// The email quotes less than Track displays. Leave room for the disclosure in both.
			const quoteLimit = MAX_REQUESTER_QUOTE_LENGTH - notice.length;
			const quote = body.length > quoteLimit ? `${cutText(body, quoteLimit - 1).trimEnd()}…` : body;
			const reply = { id: crypto.randomUUID(), body: body + disclosure };
			declineIssue(db, changes, actor, { id: issueId, reply }, agentId, quote + notice);
		}
		return;
	}
	if (change.type === "label") {
		const labelArgs = { id: issueId, labelId: change.labelId };
		if (change.added) addLabel(db, changes, actor, labelArgs, agentId);
		else removeLabel(db, changes, actor, labelArgs, agentId);
	} else {
		const issue = findLiveIssue(db, issueId);
		if (!issue) throw new MutationRejected("not_found", "Issue not found");
		const patch = patchOf(change);
		updateIssue(db, changes, actor, { id: issueId, baseVersion: issue.version, patch }, agentId);
	}
	decide(db, changes, proposal, "accepted", actor.member.userId);
}

function dismissProposal(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	args: MutationArgs<"proposal.dismiss">,
) {
	requirePerson(actor, "Only people can dismiss proposals");
	const proposal = findOpenProposal(db, args.id);
	if (!proposal) {
		throw new MutationRejected("not_found", "That proposal was already accepted or dismissed");
	}
	decide(db, changes, proposal, "dismissed", actor.member.userId);
}

/**
 * The creation time an import asks for, or now. Only admins import, and nothing is dated after
 * the server's clock, so a client's skew cannot put an issue in the future.
 */
function importedTime(actor: Actor, changes: ChangeSet, requested: number | undefined): number {
	if (requested === undefined) return changes.now;
	requireAdmin(actor, "Only admins can import with original dates");
	return Math.min(requested, changes.now);
}

function createView(db: Db, changes: ChangeSet, actor: Actor, args: MutationArgs<"view.create">) {
	if (db.select().from(schema.views).where(eq(schema.views.id, args.id)).get()) {
		throw new MutationRejected("invalid", "View id already exists");
	}
	const count = db.select({ count: sql<number>`count(*)` }).from(schema.views).get()?.count ?? 0;
	if (count >= MAX_VIEWS) {
		throw new MutationRejected("invalid", `A workspace holds at most ${MAX_VIEWS} views`);
	}

	const { personal, display, ...view } = args;
	const row: schema.ViewRow = {
		...view,
		display: displayToStore(display),
		ownerId: personal ? actor.member.userId : null,
		creatorId: actor.member.userId,
		createdAt: changes.now,
		updatedAt: changes.now,
	};
	db.insert(schema.views).values(row).run();
	changes.put("view", toView(row));
}

function updateView(db: Db, changes: ChangeSet, actor: Actor, args: MutationArgs<"view.update">) {
	const view = findEditableView(db, actor, args.id);
	const { personal, display, ...patch } = args.patch;
	// Making a shared view personal makes it the actor's; sharing a personal one gives it to all.
	const owner = personal === undefined ? {} : { ownerId: personal ? actor.member.userId : null };
	// Null clears the display options; both it and options that are all defaults are stored as null.
	const shown = display === undefined ? {} : { display: displayToStore(display) };
	const row = db
		.update(schema.views)
		.set({ ...patch, ...owner, ...shown, updatedAt: changes.now })
		.where(eq(schema.views.id, view.id))
		.returning()
		.get();
	if (row) changes.put("view", toView(row));
}

function deleteView(db: Db, changes: ChangeSet, actor: Actor, args: MutationArgs<"view.delete">) {
	const view = findEditableView(db, actor, args.id);
	db.delete(schema.views).where(eq(schema.views.id, view.id)).run();
	changes.delete("view", view.id);
}

/**
 * A view the actor may change: their own personal view, or a shared one they made or, as an
 * admin, any shared one. Someone else's personal view is not theirs to change, admins included.
 */
function findEditableView(db: Db, actor: Actor, id: string): schema.ViewRow {
	const view = db.select().from(schema.views).where(eq(schema.views.id, id)).get();
	if (!view) throw new MutationRejected("not_found", "View not found");
	const allowed =
		view.ownerId === null
			? view.creatorId === actor.member.userId || isAdminRole(actor.member.role)
			: view.ownerId === actor.member.userId;
	if (!allowed) {
		throw new MutationRejected(
			"forbidden",
			view.ownerId === null
				? "Only its creator and workspace admins can change a shared view"
				: "A personal view can only be changed by its owner",
		);
	}
	return view;
}

function requireAdmin(actor: Actor, message: string) {
	if (!isAdminRole(actor.member.role)) throw new MutationRejected("forbidden", message);
}

/** Proposals are how people stay in control of agents, so no agent decides on one. */
function requirePerson(actor: Actor, message: string) {
	if (actor.member.role === "agent") throw new MutationRejected("forbidden", message);
}

function findTeam(db: Db, id: string) {
	return db.select().from(schema.teams).where(eq(schema.teams.id, id)).get();
}

function findLiveIssue(db: Db, id: string) {
	const issue = db.select().from(schema.issues).where(eq(schema.issues.id, id)).get();
	return issue && issue.deletedAt === null ? issue : undefined;
}

/** A comment is live while it and its issue are. */
function findLiveComment(db: Db, id: string) {
	const comment = db
		.select()
		.from(schema.comments)
		.where(and(eq(schema.comments.id, id), isNull(schema.comments.deletedAt)))
		.get();
	return comment && findLiveIssue(db, comment.issueId) ? comment : undefined;
}

function findLiveProject(db: Db, id: string) {
	return db
		.select()
		.from(schema.projects)
		.where(and(eq(schema.projects.id, id), isNull(schema.projects.deletedAt)))
		.get();
}

/** A live update of a live project, with its project. */
function findLiveProjectUpdate(db: Db, id: string) {
	const update = db
		.select()
		.from(schema.projectUpdates)
		.where(and(eq(schema.projectUpdates.id, id), isNull(schema.projectUpdates.deletedAt)))
		.get();
	const project = update && findLiveProject(db, update.projectId);
	return update && project ? { update, project } : undefined;
}

function findLiveLabel(db: Db, id: string) {
	return db
		.select()
		.from(schema.labels)
		.where(and(eq(schema.labels.id, id), isNull(schema.labels.deletedAt)))
		.get();
}

/** Compared in JavaScript, because SQLite's lower() only folds ASCII. */
function assertLabelNameFree(db: Db, name: string, exceptLabelId?: string) {
	const folded = name.toLowerCase();
	const taken = db
		.select({ id: schema.labels.id, name: schema.labels.name })
		.from(schema.labels)
		.where(isNull(schema.labels.deletedAt))
		.all()
		.some((label) => label.id !== exceptLabelId && label.name.toLowerCase() === folded);
	if (taken) throw new MutationRejected("conflict", `A label named "${name}" already exists`);
}

function assertTeamKeyFree(db: Db, key: string, exceptTeamId?: string) {
	const taken = db
		.select({ id: schema.teams.id })
		.from(schema.teams)
		.where(
			exceptTeamId
				? and(eq(schema.teams.key, key), ne(schema.teams.id, exceptTeamId))
				: eq(schema.teams.key, key),
		)
		.get();
	if (taken) throw new MutationRejected("conflict", `Team key ${key} is already in use`);
}

/**
 * A parent is a live issue of the workspace, and never closes a loop: walking up from it must
 * not reach the issue itself. Deleting an issue frees its sub-issues, so every ancestor is live.
 */
function assertParent(db: Db, issueId: string, parentId: string | null) {
	if (parentId === null) return;
	if (parentId === issueId) {
		throw new MutationRejected("invalid", "An issue cannot be its own parent");
	}
	if (!findLiveIssue(db, parentId)) throw new MutationRejected("not_found", "Parent not found");
	const seen = new Set<string>();
	let ancestor: string | null = parentId;
	while (ancestor !== null && !seen.has(ancestor)) {
		if (ancestor === issueId) {
			throw new MutationRejected("invalid", "An issue cannot be under one of its sub-issues");
		}
		seen.add(ancestor);
		ancestor =
			db
				.select({ parentId: schema.issues.parentId })
				.from(schema.issues)
				.where(eq(schema.issues.id, ancestor))
				.get()?.parentId ?? null;
	}
}

function assertProjectLive(db: Db, projectId: string | null) {
	if (projectId !== null && !findLiveProject(db, projectId)) {
		throw new MutationRejected("not_found", "Project not found");
	}
}

/** An issue joins a cycle of its own team, and only one that has not completed. */
function assertCycle(db: Db, teamId: string, cycleId: string | null) {
	if (cycleId === null) return;
	const cycle = db.select().from(schema.cycles).where(eq(schema.cycles.id, cycleId)).get();
	if (!cycle) throw new MutationRejected("not_found", "Cycle not found");
	if (cycle.teamId !== teamId) {
		throw new MutationRejected("invalid", "The cycle belongs to another team");
	}
	if (cycle.completedAt !== null) throw new MutationRejected("invalid", "The cycle has completed");
}

/** A project is led by a person: an agent proposes and works, it does not lead. */
function assertLead(db: Db, leadId: string | null) {
	if (leadId === null) return;
	const lead = activeMember(db, leadId);
	if (!lead || lead.role === "agent") {
		throw new MutationRejected("invalid", "Lead is not a person in this workspace");
	}
}

function assertAssignable(db: Db, assigneeId: string | null) {
	if (assigneeId !== null && !activeMember(db, assigneeId)) {
		throw new MutationRejected("invalid", "Assignee is not a workspace member");
	}
}

// Rules: the engine. A mutation's events are evaluated against the workspace's enabled rules in
// the same write, recursively: what a rule changes is an event of its own, which other rules may
// hear of, until the chain depth cuts it off. Every firing, skip and failure lands in the rule's
// log, capped at the newest entries.

const RULE_HOUR_MS = 60 * 60 * 1000;

/** A matching trigger commits a log even when its conditions or actions do nothing. */
function ruleHearsIssueUpdate(
	db: Db,
	event: Extract<ChangeEvent, { type: "issue.updated" }>,
): boolean {
	const changed = changedTriggerFields(event.issue, event.previous);
	return allRules(db).some(
		(rule) => rule.enabled && triggerMatches(rule.trigger, event.type, changed),
	);
}

function fireRules(db: Db, changes: ChangeSet, actor: Actor): void {
	if (changes.events.length === 0) return;
	const rules = allRules(db);
	if (rules.length === 0 || !rules.some((rule) => rule.enabled)) return;
	// Grouping by trigger kind costs nothing and keeps a write's rule walk proportional
	// to the rules that can answer the event rather than to every rule in the workspace.
	const byTrigger = new Map<string, schema.RuleRow[]>();
	for (const rule of rules) {
		const group = byTrigger.get(rule.trigger.kind);
		if (group) {
			group.push(rule);
		} else {
			byTrigger.set(rule.trigger.kind, [rule]);
		}
	}
	const initial = [...changes.events];
	for (const event of initial) {
		evaluateRuleEvent(db, changes, byTrigger, rules, event, actor.member.userId, 0);
	}
}

function evaluateRuleEvent(
	db: Db,
	changes: ChangeSet,
	byTrigger: ReadonlyMap<string, schema.RuleRow[]>,
	rules: schema.RuleRow[],
	event: ChangeEvent,
	eventActorId: string,
	causeDepth: number,
): void {
	if (
		event.type !== "issue.created" &&
		event.type !== "issue.updated" &&
		event.type !== "comment.created"
	) {
		return;
	}
	let issue: schema.IssueRow | undefined;
	let changed: Set<RuleTriggerField> | null = null;
	if (event.type === "issue.created" || event.type === "issue.updated") {
		issue = event.issue;
		if (event.type === "issue.updated") {
			changed = changedTriggerFields(event.issue, event.previous);
		}
	} else if (event.type === "comment.created") {
		issue = db
			.select()
			.from(schema.issues)
			.where(and(eq(schema.issues.id, event.comment.issueId), isNull(schema.issues.deletedAt)))
			.get();
	}
	// A rule acts on live issues only: what is deleted has nothing to act on.
	if (!issue || issue.deletedAt !== null) return;

	const depth = causeDepth + 1;
	const triggerKind =
		event.type === "issue.created"
			? "issue.created"
			: event.type === "issue.updated"
				? "issue.updated"
				: "comment.created";
	for (const rule of byTrigger.get(triggerKind) ?? []) {
		if (!rule.enabled) continue;
		if (!triggerMatches(rule.trigger, event.type, changed)) continue;
		if (depth > MAX_RULE_DEPTH) {
			writeRuleLog(db, changes, rule, "skipped", "depth", issue.id);
			continue;
		}
		if (!conditionsHold(db, rule.conditions, issue, eventActorId)) {
			writeRuleLog(db, changes, rule, "skipped", "conditions", issue.id);
			continue;
		}
		if (brakePaused(db, changes, rules, rule)) continue;

		const actor = ruleActor(rule);
		const invalid = rule.actions
			.map((action) => validateAction(db, action, issue))
			.find((detail) => detail !== null);
		if (invalid) {
			writeRuleLog(db, changes, rule, "failed", invalid, issue.id);
			continue;
		}

		const before = changes.events.length;
		const checkpoint = changes.checkpoint();
		// The firing runs in a savepoint, as the rule: the oplog names the rule for what it does,
		// and a handler that refuses midway — a check validateAction cannot make, such as a
		// label limit — rolls the whole firing back rather than half of it applying. A nested
		// transactionSync is a savepoint, so the rollback never touches the person's write.
		const beforeActor = changes.getActor();
		changes.setActor(ruleActorId(rule.id));
		try {
			db.transaction((tx) => {
				for (const action of rule.actions) {
					applyRuleAction(tx, changes, actor, rule, action, issue, eventActorId);
				}
			});
		} catch {
			changes.rollback(checkpoint);
			// A failing action never rolls back what the person did; the log says the rule failed.
			writeRuleLog(db, changes, rule, "failed", "action", issue.id);
			continue;
		} finally {
			changes.setActor(beforeActor);
		}
		recordFire(db, rule, changes.now);
		writeRuleLog(db, changes, rule, "fired", null, issue.id);
		const produced = changes.events.slice(before);
		for (const next of produced) {
			evaluateRuleEvent(db, changes, byTrigger, rules, next, ruleActorId(rule.id), depth);
		}
	}
}

/** The member-shaped actor a rule writes as, so every handler treats it like any writer. */
function ruleActor(rule: schema.RuleRow): Actor {
	const id = ruleActorId(rule.id);
	return {
		member: {
			userId: id,
			name: rule.name,
			email: "",
			image: null,
			role: "member",
			proposes: [],
			removedAt: null,
		},
		clientId: id,
	};
}

/**
 * The brakes, checked before each firing. A rule pauses itself after its own limit of firings in
 * an hour; past the workspace's limit every rule pauses. Both write a log entry saying so, and a
 * paused rule is enabled no more until a person switches it back on.
 */
function brakePaused(
	db: Db,
	changes: ChangeSet,
	rules: schema.RuleRow[],
	rule: schema.RuleRow,
): boolean {
	const since = changes.now - RULE_HOUR_MS;
	pruneFireTimes(rule, since);
	if (rule.fireTimes.length >= RULE_FIRES_PER_HOUR) {
		pauseRule(db, changes, rule, "brake");
		return true;
	}
	let total = 0;
	for (const each of rules) {
		pruneFireTimes(each, since);
		total += each.fireTimes.length;
	}
	if (total >= WORKSPACE_FIRES_PER_HOUR) {
		for (const each of rules) {
			if (each.enabled) pauseRule(db, changes, each, "workspace brake");
		}
		return true;
	}
	return false;
}

function pruneFireTimes(rule: schema.RuleRow, since: number): void {
	if (rule.fireTimes.length > 0 && rule.fireTimes[0] !== undefined && rule.fireTimes[0] < since) {
		rule.fireTimes = rule.fireTimes.filter((at) => at >= since);
	}
}

/** Pauses a rule in the same write, so clients see it switch off live, with a log entry saying why. */
function pauseRule(db: Db, changes: ChangeSet, rule: schema.RuleRow, detail: string): void {
	rule.enabled = false;
	const row = db
		.update(schema.rules)
		.set({ enabled: false, updatedAt: changes.now })
		.where(eq(schema.rules.id, rule.id))
		.returning()
		.get();
	if (row) changes.put("rule", toRule(row));
	writeRuleLog(db, changes, rule, "paused", detail, null);
}

/** Records a firing for the brake. The row is the server's alone; clients never see fireTimes. */
function recordFire(db: Db, rule: schema.RuleRow, now: number): void {
	rule.fireTimes = [...rule.fireTimes, now];
	db.update(schema.rules)
		.set({ fireTimes: rule.fireTimes })
		.where(eq(schema.rules.id, rule.id))
		.run();
}

function applyRuleAction(
	db: Db,
	changes: ChangeSet,
	actor: Actor,
	rule: schema.RuleRow,
	action: RuleAction,
	issue: schema.IssueRow,
	eventActorId: string,
): void {
	// Read the issue fresh before each action: the one before may have moved it, and the fresh
	// version as base means a rule never conflicts with itself or another rule — last write wins.
	const fresh = () => {
		const row = findLiveIssue(db, issue.id);
		if (!row) throw new MutationRejected("not_found", "Issue not found");
		return row;
	};
	switch (action.kind) {
		case "setStatus":
		case "setPriority":
		case "assign":
		case "moveToCycle": {
			const current = fresh();
			const patch =
				action.kind === "setStatus"
					? { status: action.status }
					: action.kind === "setPriority"
						? { priority: action.priority }
						: action.kind === "assign"
							? { assigneeId: action.memberId }
							: { cycleId: action.cycleId };
			updateIssue(db, changes, actor, { id: issue.id, baseVersion: current.version, patch });
			return;
		}
		case "addLabel":
			addLabel(db, changes, actor, { id: issue.id, labelId: action.labelId });
			return;
		case "removeLabel":
			removeLabel(db, changes, actor, { id: issue.id, labelId: action.labelId });
			return;
		case "comment": {
			const current = fresh();
			const team = findTeam(db, current.teamId);
			const body = fillCommentTemplate(
				action.body,
				current,
				team?.key ?? "",
				actorDisplayName(db, eventActorId),
			);
			createComment(db, changes, actor, {
				id: crypto.randomUUID(),
				issueId: issue.id,
				body,
			});
			return;
		}
		case "createLinkedIssue": {
			const template = db
				.select()
				.from(schema.templates)
				.where(eq(schema.templates.id, action.templateId))
				.get();
			if (!template) throw new MutationRejected("not_found", "Template not found");
			const created = createTemplateIssue(db, changes, template, ruleActorId(rule.id));
			if (!created) throw new MutationRejected("invalid", "The template's team has no status");
			createRelation(db, changes, actor, {
				id: crypto.randomUUID(),
				type: action.relation,
				issueId: issue.id,
				relatedIssueId: created.id,
			});
			return;
		}
	}
}

/** Who a rule's comment names as the actor: a member's name, another rule's, or a system one. */
function actorDisplayName(db: Db, actorId: string): string {
	if (actorId === GITHUB_ACTOR_ID) return "GitHub";
	if (actorId === SYSTEM_ACTOR_ID) return "Track";
	const ruleId = ruleIdOfActor(actorId);
	if (ruleId !== null) {
		const rule = db.select().from(schema.rules).where(eq(schema.rules.id, ruleId)).get();
		if (rule) return `rule ${rule.name}`;
	}
	return memberName(db, actorId) ?? "Someone";
}
