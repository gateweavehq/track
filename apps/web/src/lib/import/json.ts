import {
	DEFAULT_STATUSES,
	fitsRestoreOrigins,
	ISSUE_PRIORITIES,
	PROJECT_HEALTHS,
	PROJECT_STATUSES,
	RELATION_TYPES,
	RESTORE_SIGNAL_BYTES,
	RESTORE_SIGNALS,
	restoreSignalBytes,
	type SourceRestore,
	STATUS_CATEGORIES,
	statusId,
} from "@gateweave/track-protocol";
import {
	exportedSource,
	isoDateTimeOffset,
	restoredSignal,
} from "@gateweave/track-protocol/valibot";
import * as v from "valibot";
import { EXPORT_FORMAT, EXPORT_VERSION } from "#/lib/export";
import type {
	ImportedComment,
	ImportedIssue,
	ImportedStatus,
	ImportedWorkflowStatus,
	ImportSource,
} from "./plan";

// Track's own JSON export (`workspaceToJson`), read back: issues with their comments, relations,
// parents, labels and their colors, and projects and their details, so a workspace or a team moves
// between Track workspaces, such as from a self-hosted copy to Gateweave Cloud. Archived issues
// come along archived. History stays behind: activity belongs to the people who made it, and an
// import is the importer's.

// Zod's `catch` is Valibot's `fallback`: a row that fails one field keeps the rest.
const ref = v.pipe(v.string(), v.minLength(1));
const issueReference = v.object({ id: ref });
const signalReference = v.object({
	sourceId: ref,
	issueId: v.fallback(v.optional(v.string()), undefined),
});
const nullableRef = v.fallback(v.nullable(ref), null);

const exportedIssueEntries = {
	id: ref,
	teamId: ref,
	key: v.optional(v.string()),
	title: v.string(),
	description: v.fallback(v.nullable(v.string()), null),
	status: v.fallback(v.string(), "backlog"),
	priority: v.fallback(v.picklist(ISSUE_PRIORITIES), 0),
	assigneeId: nullableRef,
	projectId: nullableRef,
	parentId: nullableRef,
	startDate: v.fallback(v.nullable(v.string()), null),
	dueDate: v.fallback(v.nullable(v.string()), null),
	estimate: v.fallback(v.nullable(v.number()), null),
	labelIds: v.fallback(v.array(v.string()), []),
	createdAt: v.fallback(v.nullable(v.number()), null),
};
const exportedIssue = v.object(exportedIssueEntries);

/**
 * An archived issue as exports write it now, whole. Exports made before it held only a slim row
 * of one (key, title, status and a few links), without these fields, and those stay behind.
 */
const wholeArchivedIssue = v.object({
	...exportedIssueEntries,
	priority: v.number(),
	labelIds: v.array(v.string()),
	createdAt: v.number(),
});

/** What the import reads of an export. Unknown fields are ignored; later versions may add some. */
const exportFile = v.object({
	// Restored sources order their senders' events after it. Only they need it.
	exportedAt: v.fallback(v.optional(isoDateTimeOffset), undefined),
	// Boards of the workspace (AGT-363), kept as written: each is checked whole again on restore.
	statusBoards: v.fallback(v.optional(v.array(v.looseObject({ key: v.string() }))), undefined),
	workspace: v.optional(v.partial(v.object({ name: v.string() }))),
	teams: v.array(v.object({ id: ref, key: v.string(), name: v.string() })),
	// Exports made before teams had their own statuses have none: their keys are the built-in ones.
	statuses: v.fallback(
		v.array(
			v.object({
				teamId: ref,
				key: v.string(),
				name: v.string(),
				category: v.picklist(STATUS_CATEGORIES),
				color: v.fallback(v.nullable(v.string()), null),
				sortOrder: v.fallback(v.string(), "a0"),
				removedAt: v.fallback(v.nullable(v.number()), null),
			}),
		),
		[],
	),
	members: v.array(v.object({ id: ref, name: v.string(), email: v.string() })),
	labels: v.array(v.object({ id: ref, name: v.string(), color: v.string() })),
	projects: v.array(
		v.object({
			id: ref,
			name: v.string(),
			description: v.fallback(v.nullable(v.string()), null),
			status: v.fallback(v.picklist(PROJECT_STATUSES), "planned"),
			leadId: nullableRef,
			targetDate: v.fallback(v.nullable(v.string()), null),
		}),
	),
	// Exports made before project updates have none. One with a health this version does not
	// know is left out rather than guessed.
	projectUpdates: v.fallback(
		v.array(
			v.fallback(
				v.nullable(
					v.object({
						id: ref,
						projectId: ref,
						authorId: v.string(),
						health: v.picklist(PROJECT_HEALTHS),
						body: v.string(),
						createdAt: v.fallback(v.nullable(v.number()), null),
					}),
				),
				null,
			),
		),
		[],
	),
	sources: v.optional(v.array(exportedSource), []),
	signals: v.optional(v.array(v.unknown()), []),
	issues: v.array(exportedIssue),
	comments: v.fallback(
		v.array(
			v.object({
				id: ref,
				issueId: ref,
				authorId: v.string(),
				body: v.string(),
				createdAt: v.fallback(v.nullable(v.number()), null),
			}),
		),
		[],
	),
	activities: v.fallback(v.array(v.unknown()), []),
	// Whole since archived issues come from the server; slim rows in exports made before that.
	archivedIssues: v.fallback(v.array(v.unknown()), []),
	// Exports made before relations existed have none.
	relations: v.fallback(
		v.array(
			v.object({
				id: ref,
				type: v.picklist(RELATION_TYPES),
				issueId: ref,
				relatedIssueId: ref,
			}),
		),
		[],
	),
});

const sourceId = (id: string) => `track:${id}`;

/** Reads an export. Throws, with a message for the person, when the file is not one. */
export function readJsonImport(text: string): { source: ImportSource; notes: string[] } {
	let data: unknown;
	try {
		data = JSON.parse(text.startsWith("﻿") ? text.slice(1) : text);
	} catch {
		throw new Error("This file is not valid JSON.");
	}
	const header = v.safeParse(v.object({ format: v.string(), version: v.number() }), data);
	if (!header.success || header.output.format !== EXPORT_FORMAT) {
		throw new Error("This JSON file is not a Gateweave Track export.");
	}
	if (header.output.version > EXPORT_VERSION) {
		throw new Error("This export was made by a newer version of Track. Update this one first.");
	}
	const parsed = v.safeParse(exportFile, data);
	if (!parsed.success) {
		const first = parsed.issues[0];
		const where =
			(first?.path ?? []).map((part) => (typeof part === "object" ? part.key : part)).join(".") ||
			"the file";
		throw new Error(`This export could not be read: ${where} is not as Track writes it.`);
	}
	const file = parsed.output;
	const archivedIssues = file.archivedIssues.flatMap((row) => {
		const whole = v.safeParse(wholeArchivedIssue, row);
		return whole.success ? [v.parse(exportedIssue, row)] : [];
	});
	const archivedIds = new Set(archivedIssues.map((issue) => issue.id));
	const slimArchived = file.archivedIssues.length - archivedIssues.length;
	const allIssues = [
		...file.issues.filter((issue) => !archivedIds.has(issue.id)),
		...archivedIssues,
	];

	const teams = new Map(file.teams.map((team) => [team.id, team]));
	const statuses = new Map(
		file.statuses.map((status) => [statusId(status.teamId, status.key), status]),
	);
	const statusOf = (teamId: string, key: string): ImportedStatus => {
		const status =
			statuses.get(statusId(teamId, key)) ?? DEFAULT_STATUSES.find((known) => known.key === key);
		return status
			? { name: status.name, category: status.category }
			: { name: key, category: "backlog" };
	};
	// Each team's live statuses, for an import that keeps the file's teams to add what it lacks.
	const teamStatuses = new Map<string, ImportedWorkflowStatus[]>();
	for (const status of file.statuses) {
		const team = teams.get(status.teamId);
		if (!team || status.removedAt !== null) continue;
		const list = teamStatuses.get(team.key) ?? [];
		list.push({
			key: status.key,
			name: status.name,
			category: status.category,
			color: status.color,
			sortOrder: status.sortOrder,
		});
		teamStatuses.set(team.key, list);
	}
	const exportedAt = file.exportedAt ?? "";
	if (file.sources.length && !exportedAt)
		throw new Error("This export could not be read: exportedAt is not as Track writes it.");
	const sources = new Map(
		file.sources.map((source) => [
			source.id,
			{
				exportedAt,
				source,
				signals: [] as SourceRestore["signals"],
				settingsTooLarge: !fitsRestoreOrigins(source.linkOrigins),
				drops: {
					outsideFile: 0,
					otherTeam: 0,
					repeatedIssue: 0,
					invalid: 0,
					alreadyLinked: 0,
					overLimit: 0,
				},
				team: teams.get(source.teamId) ?? null,
			},
		]),
	);
	if (sources.size !== file.sources.length) throw new Error("This export repeats a source id.");
	const issueTeams = new Map(allIssues.map((issue) => [issue.id, issue.teamId]));
	const seen = new Set<string>();
	const ambiguous = new Set<string>();
	for (const row of [...file.issues, ...file.archivedIssues]) {
		const issue = v.safeParse(issueReference, row);
		if (!issue.success) continue;
		const form = issue.output.id.toWellFormed();
		if (seen.has(form)) ambiguous.add(form);
		seen.add(form);
	}
	const signalBytes = new Map<string, number>();
	const linked = new Set<string>();
	for (const raw of file.signals) {
		const owner = v.safeParse(signalReference, raw);
		const restore = owner.success && sources.get(owner.output.sourceId);
		if (!restore) throw new Error("This export contains a signal with no source.");
		if (restore.settingsTooLarge) continue;
		if (owner.output?.issueId && ambiguous.has(owner.output.issueId.toWellFormed())) {
			restore.drops.repeatedIssue++;
			continue;
		}
		const parsed = v.safeParse(restoredSignal, raw);
		if (!parsed.success) {
			restore.drops.invalid++;
			continue;
		}
		const signal = parsed.output;
		if (!signal.issueId || !issueTeams.has(signal.issueId)) restore.drops.outsideFile++;
		else if (issueTeams.get(signal.issueId) !== restore.source.teamId) restore.drops.otherTeam++;
		else if (linked.has(signal.issueId)) restore.drops.alreadyLinked++;
		else if (restore.signals.length >= RESTORE_SIGNALS) restore.drops.overLimit++;
		else {
			const bytes = (signalBytes.get(signal.sourceId) ?? 2) + restoreSignalBytes(signal);
			if (bytes > RESTORE_SIGNAL_BYTES) {
				restore.drops.overLimit++;
				continue;
			}
			signalBytes.set(signal.sourceId, bytes);
			restore.signals.push(signal);
			linked.add(signal.issueId);
		}
	}
	const members = new Map(file.members.map((member) => [member.id, member]));
	const labels = new Map(file.labels.map((label) => [label.id, label]));
	const projects = new Map(file.projects.map((project) => [project.id, project]));

	const person = (id: string | null) => {
		const member = id ? members.get(id) : undefined;
		return member ? { name: member.name, email: member.email } : null;
	};

	const comments = new Map<string, ImportedComment[]>();
	for (const comment of file.comments) {
		if (!issueTeams.has(comment.issueId)) continue;
		const list = comments.get(comment.issueId) ?? [];
		list.push({
			sourceId: sourceId(comment.id),
			body: comment.body,
			author: members.get(comment.authorId)?.name ?? null,
			createdAt: comment.createdAt,
		});
		comments.set(comment.issueId, list);
	}

	const issues: ImportedIssue[] = allIssues.map((issue) => {
		const team = teams.get(issue.teamId);
		return {
			sourceId: sourceId(issue.id),
			title: issue.title,
			description: issue.description,
			status: statusOf(issue.teamId, issue.status),
			priority: issue.priority,
			labels: issue.labelIds.flatMap((id) => labels.get(id)?.name ?? []),
			assignee: person(issue.assigneeId),
			project: (issue.projectId && projects.get(issue.projectId)?.name) || null,
			parentSourceId:
				issue.parentId && issueTeams.has(issue.parentId) ? sourceId(issue.parentId) : null,
			team: team ? { key: team.key, name: team.name } : null,
			startDate: issue.startDate,
			dueDate: issue.dueDate,
			estimate: issue.estimate,
			createdAt: issue.createdAt,
			url: null,
			reference: issue.key ?? null,
			comments: comments.get(issue.id) ?? [],
			archived: archivedIds.has(issue.id),
		};
	});

	const notes: string[] = [];
	if (slimArchived > 0) {
		const one = slimArchived === 1;
		notes.push(
			`${slimArchived} archived ${one ? "issue stays" : "issues stay"} behind: the export has only ${one ? "its" : "their"} title and status, not ${one ? "its" : "their"} details. Export again with a newer version of Track to bring ${one ? "it" : "them"} along.`,
		);
	}
	if (file.activities.length > 0) {
		notes.push(
			"The issues' history stays behind: an import brings issues, comments and relations.",
		);
	}
	const linksFiles = [
		...allIssues.map((issue) => issue.description),
		...file.comments.map((c) => c.body),
	].some((text) => text?.includes("](/api/files/"));
	if (linksFiles) {
		notes.push(
			"Attached files do not travel with an export: their links work only where the export was made, for members there. Add the files again to keep them.",
		);
	}
	return {
		source: {
			name: file.workspace?.name?.trim() || "Track",
			issues,
			labelColors: new Map(file.labels.map((label) => [label.name, label.color])),
			projects: file.projects.map((project) => ({
				name: project.name,
				description: project.description,
				status: project.status,
				lead: person(project.leadId),
				targetDate: project.targetDate,
				updates: file.projectUpdates.flatMap((update) =>
					update && update.projectId === project.id
						? [
								{
									sourceId: sourceId(update.id),
									health: update.health,
									body: update.body,
									author: members.get(update.authorId)?.name ?? null,
									createdAt: update.createdAt,
								},
							]
						: [],
				),
			})),
			relations: file.relations
				.filter(
					(relation) => issueTeams.has(relation.issueId) && issueTeams.has(relation.relatedIssueId),
				)
				.map((relation) => ({
					sourceId: sourceId(relation.id),
					type: relation.type,
					issueSourceId: sourceId(relation.issueId),
					relatedIssueSourceId: sourceId(relation.relatedIssueId),
				})),
			teamStatuses,
			sources: [...sources.values()],
			statusBoards: file.statusBoards,
		},
		notes,
	};
}
