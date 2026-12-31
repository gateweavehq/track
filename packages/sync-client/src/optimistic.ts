import {
	type ActiveIssue,
	AGENT_CHANGE_KINDS,
	compareStatuses,
	dayIn,
	defaultStatuses,
	displayToStore,
	effectiveCommentRouting,
	firstStatus,
	type Issue,
	type IssueTemplate,
	isActiveIssue,
	isAdminRole,
	isClosedCategory,
	MAX_LABELS_PER_ISSUE,
	MAX_RULES,
	MAX_TEMPLATES_PER_TEAM,
	MAX_VIEWS,
	type MemberRole,
	nextRepeatDay,
	type ProposedChange,
	privateId,
	type SavedView,
	type SyncedIssue,
	statusId,
	type TemplateRepeat,
	toSyncedIssue,
	type WorkflowStatus,
} from "@gateweave/track-protocol";
import type { Draft, PendingMutation } from "./store";

/**
 * Predicts a mutation's effect so the UI can show it before the server confirms it. Mirrors the
 * server's mutation logic closely enough to be convincing; the server's result always replaces
 * the prediction. Anything the server would reject is skipped here rather than reported, and the
 * rejection arrives from the server.
 *
 * Runs again on every rebase, including after the server has applied the mutation but before its
 * ack arrives, so each case must be safe to apply to state that already contains its effect.
 */
export function applyOptimistic(draft: Draft, pending: PendingMutation, userId: string): void {
	const { mutation, createdAt: now } = pending;
	switch (mutation.name) {
		case "team.create": {
			const { id, key, name } = mutation.args;
			if (draft.get("team", id)) return;
			draft.put("team", {
				id,
				key,
				name,
				cycles: null,
				archiveAfterMonths: null,
				closeAfterMonths: null,
				intakeForm: false,
				intakeEmail: false,
				intakeFollowers: [],
				createdAt: now,
				updatedAt: now,
			});
			for (const status of defaultStatuses(id, now)) draft.put("status", status);
			return;
		}
		case "status.create": {
			const { teamId, key, ...fields } = mutation.args;
			const id = statusId(teamId, key);
			if (!isAdmin(draft, userId) || !draft.get("team", teamId) || draft.get("status", id)) return;
			if (sameName(teamStatuses(draft, teamId), fields.name)) return;
			draft.put("status", {
				...fields,
				id,
				teamId,
				key,
				createdAt: now,
				updatedAt: now,
				removedAt: null,
			});
			return;
		}
		case "status.update": {
			const { teamId, key, patch } = mutation.args;
			const status = draft.get("status", statusId(teamId, key));
			if (!isAdmin(draft, userId) || !status || status.removedAt !== null) return;
			const others = teamStatuses(draft, teamId).filter((other) => other.key !== key);
			if (patch.name !== undefined && sameName(others, patch.name)) return;
			if (patch.category !== undefined && !keepsCompleted(others, status, patch.category)) return;
			draft.put("status", { ...status, ...patch, updatedAt: now });
			// A status that stops closing its issues restores the archived ones, and one that starts
			// closing them declines the requests in it: a request is never closed.
			if (patch.category !== undefined) {
				const closes = isClosedCategory(patch.category);
				// Restoring waits for the server, which sends the issue back whole.
				for (const issue of [...draft.values("issue")]) {
					if (issue.teamId !== teamId || issue.status !== key || !isActiveIssue(issue)) continue;
					if (closes && issue.intake) {
						draft.put("issue", { ...issue, intake: false, updatedAt: now });
					}
				}
			}
			return;
		}
		case "status.delete": {
			const { teamId, key, moveTo } = mutation.args;
			const status = draft.get("status", statusId(teamId, key));
			const target = draft.get("status", statusId(teamId, moveTo));
			if (!isAdmin(draft, userId) || !status || status.removedAt !== null) return;
			if (!target || target.removedAt !== null || moveTo === key) return;
			const others = teamStatuses(draft, teamId).filter((other) => other.key !== key);
			if (!keepsCompleted(others, status, null)) return;
			draft.put("status", { ...status, removedAt: now, updatedAt: now });
			const reopens = !isClosedCategory(target.category);
			for (const issue of [...draft.values("issue")]) {
				if (issue.teamId !== teamId || issue.status !== key) continue;
				if (isActiveIssue(issue)) {
					const intake = reopens && issue.intake;
					draft.put("issue", { ...issue, status: moveTo, intake, updatedAt: now });
				} else if (!reopens) {
					// An archived issue it reopens comes back from the server whole.
					draft.put("issue", { ...issue, status: moveTo });
				}
			}
			return;
		}
		case "team.update": {
			const team = draft.get("team", mutation.args.id);
			if (!team) return;
			// The cycles themselves are the server's to date, make and remove, and the request
			// form's link and the intake email address are the server's to make.
			const { cycles, intakeForm, intakeEmail, ...patch } = mutation.args.patch;
			const settings = cycles && { weeks: cycles.weeks, timeZone: cycles.timeZone };
			// As on the server: whoever opens a way in starts following what comes through it.
			const opened =
				(intakeForm === true && !team.intakeForm) || (intakeEmail === true && !team.intakeEmail);
			draft.put("team", {
				...team,
				...patch,
				...(opened &&
					!team.intakeFollowers.includes(userId) && {
						intakeFollowers: [...team.intakeFollowers, userId],
					}),
				...(cycles === undefined ? {} : { cycles: settings }),
				...(intakeForm !== undefined && { intakeForm }),
				...(intakeEmail !== undefined && { intakeEmail }),
				updatedAt: now,
			});
			return;
		}
		case "issue.create": {
			const args = mutation.args;
			if (draft.get("issue", args.id) || !draft.get("team", args.teamId)) return;
			const status = args.status ?? firstStatus(teamStatuses(draft, args.teamId))?.key;
			if (status === undefined || !isLiveStatus(draft, args.teamId, status)) return;
			// A request is never closed.
			if (args.intake && isClosedStatus(draft, args.teamId, status)) return;
			if (args.labelIds.some((labelId) => !draft.get("label", labelId))) return;
			if (args.projectId !== null && !draft.get("project", args.projectId)) return;
			if (args.cycleId !== null && !isJoinable(draft, args.cycleId, args.teamId)) return;
			draft.put("issue", {
				...args,
				status,
				labelIds: [...new Set(args.labelIds)],
				// The server assigns the real number; this guess is replaced when the issue arrives.
				number: nextIssueNumber(draft, args.teamId),
				creatorId: userId,
				version: 0,
				createdAt: Math.min(args.createdAt ?? now, now),
				updatedAt: now,
				archivedAt: null,
				intake: args.intake ?? false,
				outboundExcluded: false,
			});
			return;
		}
		case "issue.update": {
			const { id, patch } = mutation.args;
			// An archived issue is the server's to change: the replica holds only part of it.
			const issue = wholeIssue(draft, id);
			if (patch.projectId && !draft.get("project", patch.projectId)) return;
			if (!issue) return;
			if (patch.cycleId && patch.cycleId !== issue.cycleId) {
				if (!isJoinable(draft, patch.cycleId, issue.teamId)) return;
			}
			if (patch.status !== undefined && !isLiveStatus(draft, issue.teamId, patch.status)) return;
			// A request is never closed: a person declines it instead.
			if (issue.intake && patch.status !== undefined) {
				if (isClosedStatus(draft, issue.teamId, patch.status)) return;
			}
			draft.put("issue", { ...issue, ...patch, updatedAt: now });
			return;
		}
		case "activity.undo":
		case "activity.undoBatch":
			// Only the server can verify the original value and exact field stamp.
			return;
		case "issue.archive": {
			const { id, archived } = mutation.args;
			const issue = draft.get("issue", id);
			if (!issue || (issue.archivedAt !== null) === archived) return;
			// Restoring waits for the server, which sends the issue back whole with all it had.
			if (!isActiveIssue(issue) || issue.intake) return;
			if (!isClosedStatus(draft, issue.teamId, issue.status)) return;
			archive(draft, issue, now);
			return;
		}
		case "issue.approve":
		case "issue.revokeApproval":
		case "holds.initialize":
		case "holds.set":
		case "holds.clear":
			// Approvals and holds live inside the workspace object only: nothing of them replicates,
			// so there is nothing to predict. The server's acceptance or rejection stands alone.
			return;
		case "issue.accept": {
			const { id, status } = mutation.args;
			const issue = wholeIssue(draft, id);
			if (!issue?.intake || isAgent(draft, userId)) return;
			if (status !== undefined) {
				if (!isLiveStatus(draft, issue.teamId, status)) return;
				if (isClosedStatus(draft, issue.teamId, status)) return;
			}
			draft.put("issue", {
				...issue,
				intake: false,
				status: status ?? issue.status,
				updatedAt: now,
			});
			return;
		}
		case "issue.decline": {
			const { id, reply } = mutation.args;
			const issue = wholeIssue(draft, id);
			if (!issue?.intake || isAgent(draft, userId)) return;
			const canceled = teamStatuses(draft, issue.teamId)
				.sort(compareStatuses)
				.find((status) => status.category === "canceled");
			if (!canceled) return;
			if (reply && !draft.get("comment", reply.id)) {
				const { id: commentId, body } = reply;
				draft.put("comment", {
					id: commentId,
					issueId: id,
					body,
					authorId: userId,
					createdAt: now,
					updatedAt: now,
				});
			}
			draft.put("issue", { ...issue, intake: false, status: canceled.key, updatedAt: now });
			return;
		}
		case "issue.delete": {
			const { id } = mutation.args;
			// The server drops the issue's comments and history with it.
			for (const comment of [...draft.values("comment")]) {
				if (comment.issueId === id) draft.delete("comment", comment.id);
			}
			for (const activity of [...draft.values("activity")]) {
				if (activity.issueId === id) draft.delete("activity", activity.id);
			}
			for (const proposal of [...draft.values("proposal")]) {
				if (proposal.issueId === id) draft.delete("proposal", proposal.id);
			}
			// Its relations go, and its sub-issues stay as top-level issues.
			for (const relation of [...draft.values("relation")]) {
				if (relation.issueId === id || relation.relatedIssueId === id) {
					draft.delete("relation", relation.id);
				}
			}
			for (const child of [...draft.values("issue")]) {
				if (child.parentId === id) changeIssue(draft, child, { parentId: null }, now);
			}
			draft.delete("issue", id);
			return;
		}
		case "issue.addLabel": {
			const { id, labelId } = mutation.args;
			const issue = wholeIssue(draft, id);
			if (!issue || !draft.get("label", labelId) || issue.labelIds.includes(labelId)) return;
			if (issue.labelIds.length >= MAX_LABELS_PER_ISSUE) return;
			draft.put("issue", { ...issue, labelIds: [...issue.labelIds, labelId], updatedAt: now });
			return;
		}
		case "issue.removeLabel": {
			const { id, labelId } = mutation.args;
			const issue = wholeIssue(draft, id);
			if (!issue?.labelIds.includes(labelId)) return;
			draft.put("issue", withoutLabel(issue, labelId, now));
			return;
		}
		case "rule.create": {
			const { id, ...fields } = mutation.args;
			if (draft.get("rule", id)) return;
			if ([...draft.values("rule")].length >= MAX_RULES) return;
			draft.put("rule", {
				id,
				...fields,
				creatorId: userId,
				createdAt: now,
				updatedAt: now,
			});
			return;
		}
		case "rule.update": {
			const rule = draft.get("rule", mutation.args.id);
			if (rule) draft.put("rule", { ...rule, ...mutation.args.patch, updatedAt: now });
			return;
		}
		case "rule.delete": {
			draft.delete("rule", mutation.args.id);
			return;
		}
		case "label.create": {
			const { id, name, color } = mutation.args;
			if (draft.get("label", id)) return;
			draft.put("label", { id, name, color, createdAt: now, updatedAt: now });
			return;
		}
		case "label.update": {
			const label = draft.get("label", mutation.args.id);
			if (label) draft.put("label", { ...label, ...mutation.args.patch, updatedAt: now });
			return;
		}
		case "label.delete": {
			const { id } = mutation.args;
			for (const issue of [...draft.values("issue")]) {
				if (isActiveIssue(issue) && issue.labelIds.includes(id)) {
					draft.put("issue", withoutLabel(issue, id, now));
				}
			}
			for (const template of [...draft.values("template")]) {
				if (!template.labelIds.includes(id)) continue;
				const labelIds = template.labelIds.filter((labelId) => labelId !== id);
				draft.put("template", { ...template, labelIds, updatedAt: now });
			}
			draft.delete("label", id);
			return;
		}
		case "project.create": {
			const { id, ...fields } = mutation.args;
			if (draft.get("project", id) || isAgent(draft, userId) || !isLead(draft, fields.leadId)) {
				return;
			}
			draft.put("project", { id, ...fields, createdAt: now, updatedAt: now });
			return;
		}
		case "project.update": {
			const { id, patch } = mutation.args;
			const project = draft.get("project", id);
			if (!project || isAgent(draft, userId)) return;
			if (patch.leadId !== undefined && !isLead(draft, patch.leadId)) return;
			draft.put("project", { ...project, ...patch, updatedAt: now });
			return;
		}
		case "project.delete": {
			const { id } = mutation.args;
			const role = draft.get("member", userId)?.role;
			if (!draft.get("project", id) || role === undefined || !isAdminRole(role)) return;
			for (const issue of [...draft.values("issue")]) {
				if (issue.projectId === id) changeIssue(draft, issue, { projectId: null }, now);
			}
			for (const update of [...draft.values("projectUpdate")]) {
				if (update.projectId === id) draft.delete("projectUpdate", update.id);
			}
			draft.delete("project", id);
			return;
		}
		case "projectUpdate.create": {
			const { id, projectId, health, body } = mutation.args;
			if (draft.get("projectUpdate", id) || !draft.get("project", projectId)) return;
			draft.put("projectUpdate", {
				id,
				projectId,
				authorId: userId,
				health,
				body,
				createdAt: Math.min(mutation.args.createdAt ?? now, now),
				updatedAt: now,
			});
			return;
		}
		case "projectUpdate.update": {
			const update = draft.get("projectUpdate", mutation.args.id);
			if (!update || update.authorId !== userId) return;
			const { patch } = mutation.args;
			if (
				(patch.health ?? update.health) === update.health &&
				(patch.body ?? update.body) === update.body
			)
				return;
			draft.put("projectUpdate", { ...update, ...patch, updatedAt: now });
			return;
		}
		case "projectUpdate.delete": {
			const update = draft.get("projectUpdate", mutation.args.id);
			if (!update) return;
			const role = draft.get("member", userId)?.role;
			if (update.authorId !== userId && (role === undefined || !isAdminRole(role))) return;
			draft.delete("projectUpdate", update.id);
			return;
		}
		case "cycle.update": {
			const cycle = draft.get("cycle", mutation.args.id);
			if (cycle) draft.put("cycle", { ...cycle, ...mutation.args.patch, updatedAt: now });
			return;
		}
		case "comment.create": {
			const { id, issueId, body } = mutation.args;
			// Routing is server-only. Wait for validation of recipients and workspace links.
			if (effectiveCommentRouting(mutation.args.routing)) return;
			// A comment on an archived issue never reaches the replica.
			if (draft.get("comment", id) || !wholeIssue(draft, issueId)) return;
			const createdAt = Math.min(mutation.args.createdAt ?? now, now);
			// What an import brings was not typed here, so the server does not mark it.
			const via = mutation.args.createdAt === undefined ? ({ via: "app" } as const) : {};
			draft.put("comment", {
				id,
				issueId,
				body,
				authorId: userId,
				createdAt,
				updatedAt: now,
				...via,
			});
			return;
		}
		case "comment.update": {
			const comment = draft.get("comment", mutation.args.id);
			if (!comment || comment.authorId !== userId || comment.body === mutation.args.body) return;
			draft.put("comment", { ...comment, body: mutation.args.body, updatedAt: now });
			return;
		}
		case "comment.delete": {
			const comment = draft.get("comment", mutation.args.id);
			if (!comment) return;
			const role = draft.get("member", userId)?.role;
			if (comment.authorId !== userId && (role === undefined || !isAdminRole(role))) return;
			draft.delete("comment", comment.id);
			return;
		}
		case "relation.create": {
			const { id, type, issueId, relatedIssueId } = mutation.args;
			if (draft.get("relation", id) || issueId === relatedIssueId) return;
			if (!draft.get("issue", issueId) || !draft.get("issue", relatedIssueId)) return;
			// Two issues have one relation at most: the pair's current one is kept or replaced.
			for (const existing of [...draft.values("relation")]) {
				const pair =
					(existing.issueId === issueId && existing.relatedIssueId === relatedIssueId) ||
					(existing.issueId === relatedIssueId && existing.relatedIssueId === issueId);
				if (!pair) continue;
				if (existing.type === type && (type === "related" || existing.issueId === issueId)) return;
				draft.delete("relation", existing.id);
			}
			draft.put("relation", {
				id,
				type,
				issueId,
				relatedIssueId,
				creatorId: userId,
				createdAt: now,
			});
			return;
		}
		case "relation.delete": {
			draft.delete("relation", mutation.args.id);
			return;
		}
		case "view.create": {
			const { personal, display, ...view } = mutation.args;
			if (draft.get("view", view.id)) return;
			if ([...draft.values("view")].length >= MAX_VIEWS) return;
			draft.put("view", {
				...view,
				display: displayToStore(display),
				ownerId: personal ? userId : null,
				creatorId: userId,
				createdAt: now,
				updatedAt: now,
			});
			return;
		}
		case "view.update": {
			const view = draft.get("view", mutation.args.id);
			if (!view || !canEditView(view, userId, draft.get("member", userId)?.role)) return;
			const { personal, display, ...patch } = mutation.args.patch;
			draft.put("view", {
				...view,
				...patch,
				...(display === undefined ? {} : { display: displayToStore(display) }),
				...(personal === undefined ? {} : { ownerId: personal ? userId : null }),
				updatedAt: now,
			});
			return;
		}
		case "view.delete": {
			const view = draft.get("view", mutation.args.id);
			if (view && canEditView(view, userId, draft.get("member", userId)?.role)) {
				draft.delete("view", view.id);
			}
			return;
		}
		case "template.create": {
			const { id, teamId, ...fields } = mutation.args;
			if (draft.get("template", id) || !draft.get("team", teamId)) return;
			const theirs = [...draft.values("template")].filter((each) => each.teamId === teamId);
			if (theirs.length >= MAX_TEMPLATES_PER_TEAM || templateNameTaken(theirs, fields.name)) return;
			if (!templateFieldsValid(draft, fields)) return;
			if (fields.repeat && fields.title.trim() === "") return;
			const labelIds = [...new Set(fields.labelIds)];
			const nextOn = fields.repeat && nextIssueDay(fields.repeat, now);
			draft.put("template", {
				id,
				teamId,
				...fields,
				labelIds,
				nextOn,
				createdAt: now,
				updatedAt: now,
			});
			return;
		}
		case "template.update": {
			const template = draft.get("template", mutation.args.id);
			if (!template) return;
			const { patch } = mutation.args;
			const theirs = [...draft.values("template")].filter(
				(each) => each.teamId === template.teamId && each.id !== template.id,
			);
			if (patch.name !== undefined && templateNameTaken(theirs, patch.name)) return;
			if (!templateFieldsValid(draft, patch)) return;
			const repeat = patch.repeat === undefined ? template.repeat : patch.repeat;
			if (repeat && (patch.title ?? template.title).trim() === "") return;
			const labels = patch.labelIds === undefined ? {} : { labelIds: [...new Set(patch.labelIds)] };
			// The server also skips the day of the last issue, which the replica does not know.
			const schedule =
				patch.repeat === undefined
					? {}
					: { nextOn: patch.repeat && nextIssueDay(patch.repeat, now) };
			draft.put("template", { ...template, ...patch, ...labels, ...schedule, updatedAt: now });
			return;
		}
		case "template.delete": {
			draft.delete("template", mutation.args.id);
			return;
		}
		case "agent.update": {
			const { id, patch } = mutation.args;
			const role = draft.get("member", userId)?.role;
			const agent = draft.get("member", id);
			if (role === undefined || !isAdminRole(role) || agent?.role !== "agent") return;
			if (patch.proposes === undefined) return;
			const wanted = new Set(patch.proposes);
			draft.put("member", {
				...agent,
				proposes: AGENT_CHANGE_KINDS.filter((kind) => wanted.has(kind)),
			});
			return;
		}
		case "proposal.accept": {
			const proposal = draft.get("proposal", mutation.args.id);
			const issue = proposal && wholeIssue(draft, proposal.issueId);
			// Once the server has decided, the proposal is gone and the issue already has the change.
			if (!proposal || !issue || draft.get("member", userId)?.role === "agent") return;
			const accepted = withChange(draft, issue, proposal.change, now);
			if (accepted) draft.put("issue", accepted);
			draft.delete("proposal", proposal.id);
			return;
		}
		case "proposal.dismiss": {
			if (draft.get("member", userId)?.role === "agent") return;
			draft.delete("proposal", mutation.args.id);
			return;
		}
		case "issue.subscribe": {
			const { issueId, subscribed } = mutation.args;
			if (!draft.get("issue", issueId) || draft.get("member", userId)?.role === "agent") return;
			const id = privateId(issueId, userId);
			if (draft.get("subscription", id)?.subscribed === subscribed) return;
			draft.put("subscription", { id, issueId, memberId: userId, subscribed, updatedAt: now });
			return;
		}
		case "team.followIntake": {
			const { teamId, following } = mutation.args;
			const team = draft.get("team", teamId);
			if (!team || draft.get("member", userId)?.role === "agent") return;
			if (team.intakeFollowers.includes(userId) === following) return;
			draft.put("team", {
				...team,
				intakeFollowers: following
					? [...team.intakeFollowers, userId]
					: team.intakeFollowers.filter((id) => id !== userId),
				updatedAt: now,
			});
			return;
		}
		case "inbox.update": {
			const { items, patch } = mutation.args;
			for (const { issueId, seen } of items) {
				const item = draft.get("inbox", privateId(issueId, userId));
				if (!item) continue;
				// As on the server: dismissing an item never takes news the person has not seen.
				const current = item.updatedAt <= seen;
				const next = { ...item };
				if (patch.read === true && current) next.unread = 0;
				if (patch.read === false) next.unread = Math.max(1, item.unread);
				if (patch.archived === true && current) {
					next.archivedAt = item.archivedAt ?? now;
					next.unread = 0;
				}
				if (patch.archived === false) next.archivedAt = null;
				if (patch.snoozedUntil !== undefined && (patch.snoozedUntil === null || current)) {
					next.snoozedUntil = patch.snoozedUntil;
				}
				draft.put("inbox", next);
			}
			return;
		}
	}
}

/** The issue with a proposed change made, or null where the server would not make it. */
function withChange(
	draft: Draft,
	issue: ActiveIssue,
	change: ProposedChange,
	now: number,
): ActiveIssue | null {
	switch (change.type) {
		case "title":
			return { ...issue, title: change.to, updatedAt: now };
		case "description":
			return { ...issue, description: change.to, updatedAt: now };
		case "status":
			if (!isLiveStatus(draft, issue.teamId, change.to)) return null;
			return { ...issue, status: change.to, updatedAt: now };
		case "priority":
			return { ...issue, priority: change.to, updatedAt: now };
		case "assignee":
			return { ...issue, assigneeId: change.to, updatedAt: now };
		case "project":
			if (change.to !== null && !draft.get("project", change.to)) return null;
			return { ...issue, projectId: change.to, updatedAt: now };
		case "label": {
			const has = issue.labelIds.includes(change.labelId);
			if (!change.added) return has ? withoutLabel(issue, change.labelId, now) : null;
			if (has || !draft.get("label", change.labelId)) return null;
			if (issue.labelIds.length >= MAX_LABELS_PER_ISSUE) return null;
			return { ...issue, labelIds: [...issue.labelIds, change.labelId], updatedAt: now };
		}
		case "intake": {
			if (!issue.intake) return null;
			if (change.accepted) {
				const status = change.status ?? issue.status;
				if (!isLiveStatus(draft, issue.teamId, status)) return null;
				if (isClosedStatus(draft, issue.teamId, status)) return null;
				return { ...issue, intake: false, status, updatedAt: now };
			}
			const canceled = teamStatuses(draft, issue.teamId)
				.sort(compareStatuses)
				.find((status) => status.category === "canceled");
			if (!canceled) return null;
			return { ...issue, intake: false, status: canceled.key, updatedAt: now };
		}
	}
}

/** The server's rule: an issue joins a cycle of its own team that has not completed. */
function isJoinable(draft: Draft, cycleId: string, teamId: string): boolean {
	const cycle = draft.get("cycle", cycleId);
	return cycle !== undefined && cycle.teamId === teamId && cycle.completedAt === null;
}

function isAdmin(draft: Draft, userId: string): boolean {
	const role = draft.get("member", userId)?.role;
	return role !== undefined && isAdminRole(role);
}

/** A team's live statuses. */
function teamStatuses(draft: Draft, teamId: string): WorkflowStatus[] {
	return [...draft.values("status")].filter(
		(status) => status.teamId === teamId && status.removedAt === null,
	);
}

/** The server's rule: a status of the completed or canceled category closes an issue. */
function isClosedStatus(draft: Draft, teamId: string, key: string): boolean {
	const status = draft.get("status", statusId(teamId, key));
	return status !== undefined && isClosedCategory(status.category);
}

function isLiveStatus(draft: Draft, teamId: string, key: string): boolean {
	const status = draft.get("status", statusId(teamId, key));
	return status !== undefined && status.removedAt === null;
}

/** The server's rule: names are unique in a team, ignoring case. */
function sameName(statuses: WorkflowStatus[], name: string): boolean {
	const wanted = name.trim().toLowerCase();
	return statuses.some((status) => status.name.toLowerCase() === wanted);
}

/** The server's rule: a team keeps a completed status. `category` is null for a removal. */
function keepsCompleted(
	others: WorkflowStatus[],
	status: WorkflowStatus,
	category: WorkflowStatus["category"] | null,
): boolean {
	if (status.category !== "completed" || category === "completed") return true;
	return others.some((other) => other.category === "completed");
}

function isAgent(draft: Draft, userId: string): boolean {
	return draft.get("member", userId)?.role === "agent";
}

/** Whether the server would take this member as a project's lead: a person, or no one. */
function isLead(draft: Draft, leadId: string | null): boolean {
	if (leadId === null) return true;
	const lead = draft.get("member", leadId);
	return lead !== undefined && lead.role !== "agent" && lead.removedAt === null;
}

function templateNameTaken(templates: IssueTemplate[], name: string): boolean {
	const folded = name.toLowerCase();
	return templates.some((template) => template.name.toLowerCase() === folded);
}

/** Labels that are all live and an assignee still in the workspace, as the server requires. */
function templateFieldsValid(
	draft: Draft,
	fields: Partial<Pick<IssueTemplate, "labelIds" | "assigneeId">>,
): boolean {
	if (fields.labelIds?.some((labelId) => !draft.get("label", labelId))) return false;
	if (fields.assigneeId) {
		const assignee = draft.get("member", fields.assigneeId);
		if (!assignee || assignee.removedAt !== null) return false;
	}
	return true;
}

/** The day a schedule makes its next issue, from today in its time zone. */
function nextIssueDay(repeat: TemplateRepeat, now: number): string {
	return nextRepeatDay(repeat, dayIn(repeat.timeZone, now));
}

/** The issue, if the replica holds it whole: not archived. */
function wholeIssue(draft: Draft, id: string): ActiveIssue | undefined {
	const issue = draft.get("issue", id);
	return issue && isActiveIssue(issue) ? issue : undefined;
}

/** Changes fields that an archived issue's slim row has too; only a whole one has `updatedAt`. */
function changeIssue(
	draft: Draft,
	issue: SyncedIssue,
	change: Partial<Pick<Issue, "projectId" | "cycleId" | "parentId">>,
	now: number,
): void {
	draft.put(
		"issue",
		isActiveIssue(issue) ? { ...issue, ...change, updatedAt: now } : { ...issue, ...change },
	);
}

/**
 * Archives an issue as the server will send it: slim, and without its comments, history,
 * proposals and the pull requests that link no other issue the replica holds whole.
 */
function archive(draft: Draft, issue: ActiveIssue, now: number): void {
	draft.put("issue", toSyncedIssue({ ...issue, archivedAt: now, updatedAt: now }));
	for (const entity of ["comment", "activity", "proposal"] as const) {
		for (const row of [...draft.values(entity)]) {
			if (row.issueId === issue.id) draft.delete(entity, row.id);
		}
	}
	for (const pullRequest of [...draft.values("pullRequest")]) {
		if (!pullRequest.issueIds.includes(issue.id)) continue;
		const linked = pullRequest.issueIds.map((id) => draft.get("issue", id));
		if (!linked.some((other) => other !== undefined && isActiveIssue(other))) {
			draft.delete("pullRequest", pullRequest.id);
		}
	}
}

function withoutLabel(issue: ActiveIssue, labelId: string, now: number): ActiveIssue {
	return { ...issue, labelIds: issue.labelIds.filter((id) => id !== labelId), updatedAt: now };
}

function nextIssueNumber(draft: Draft, teamId: string): number {
	let max = 0;
	for (const issue of draft.values("issue")) {
		if (issue.teamId === teamId && issue.number > max) max = issue.number;
	}
	return max + 1;
}

/** The server's rule: a personal view is its owner's; a shared one its creator's and admins'. */
function canEditView(view: SavedView, userId: string, role: MemberRole | undefined): boolean {
	if (view.ownerId !== null) return view.ownerId === userId;
	return view.creatorId === userId || (role !== undefined && isAdminRole(role));
}
