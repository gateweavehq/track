import {
	type ActiveIssue,
	type Activity,
	type ArchivedIssues,
	type Comment,
	type Cycle,
	compareStatuses,
	type Issue,
	type IssueRelation,
	isActiveIssue,
	type Label,
	type Member,
	type Project,
	type ProjectUpdate,
	type Signal,
	type Source,
	type SyncedIssue,
	type Team,
	type WorkflowStatus,
} from "@gateweave/track-protocol";
import { exportedSignal, exportedSource } from "@gateweave/track-protocol/valibot";
import type { SyncState } from "@gateweave/track-sync-client";
import * as v from "valibot";
import { PRIORITY_META } from "#/components/issues/meta";
import { issueKey } from "./issues";
import { statusOf } from "./statuses";

// Exports are built in the browser from the local replica, and these functions only turn data
// into the file's text. The replica holds an archived issue as a slim row, so the rest of the
// archived issues comes from the server (`fetchArchivedIssues`) and is passed in as `archived`,
// read the way the page of one is: through the sync gateway, for members only, a page at a time.
// One the server restored before the replica heard comes whole as `restored`. Without it, as
// offline, an export leaves archived issues out and says so; it never passes a slim row off as a
// whole issue.

export const EXPORT_FORMAT = "gateweave-track-export";
export const EXPORT_VERSION = 1;

/** The CSV columns, in order. A CSV importer reads the file back by these headers. */
export const CSV_COLUMNS = [
	"Key",
	"Title",
	"Description",
	"Team",
	"Status",
	"Priority",
	"Assignee",
	"Creator",
	"Project",
	"Parent",
	"Labels",
	"Start date",
	"Due date",
	"Estimate",
	"Created",
	"Updated",
] as const;

/** What an export reads: the replica's tables, read more than once, and whose workspace they are. */
export interface ExportSource {
	workspace: { slug: string; name: string };
	/** Status boards, read from the server at export time: they live in no replica (AGT-363). */
	statusBoards?: readonly import("@gateweave/track-protocol").StatusBoard[];
	sources?: readonly Source[];
	signals?: readonly Signal[];
	teams: readonly Team[];
	statuses: readonly WorkflowStatus[];
	members: readonly Member[];
	labels: readonly Label[];
	projects: readonly Project[];
	/** Exported whole, with their projects. Sources from before project updates have none. */
	projectUpdates?: readonly ProjectUpdate[];
	cycles: readonly Cycle[];
	/** Archived ones as their slim rows, as the replica holds them. */
	issues: readonly SyncedIssue[];
	comments: readonly Comment[];
	activities: readonly Activity[];
	relations: readonly IssueRelation[];
	/**
	 * The archived issues whole, with their comments and history, as the server sent them. Left
	 * out, the export has no archived issues, and the JSON's `notes` say how many it left out.
	 */
	archived?: ArchivedIssues | null;
	/**
	 * Issues the replica still holds archived that the server has restored, whole, with their
	 * comments and history (`fetchMissingArchived`). They are exported with the issues that are not
	 * archived, unless the replica has heard of the restore by then and holds them whole itself.
	 */
	restored?: ArchivedIssues | null;
	/**
	 * The server-derived classification of issues whose contents a portable copy must not carry:
	 * respondent feedback filed through a protected intake. The ids come from state the server
	 * writes with the issue itself, never inferred here. A protected issue is omitted whole
	 * — its comments, history, relations and signal references go with it — and the omission is
	 * reported as counts, never by key or title.
	 */
	protectedIssueIds?: ReadonlySet<string>;
}

/** How much of each kind an export omitted because it belonged to protected issues. */
export interface Omissions {
	issues: number;
	comments: number;
	activities: number;
	relations: number;
	signals: number;
}

const NO_OMISSIONS: Omissions = { issues: 0, comments: 0, activities: 0, relations: 0, signals: 0 };

/** What a JSON export says about the protected rows it left out: counts, never keys or titles. */
export function omissionsNote(omitted: Omissions): string {
	const parts = [
		omitted.issues > 0
			? `${omitted.issues} protected ${omitted.issues === 1 ? "issue" : "issues"}`
			: null,
		omitted.comments > 0
			? `${omitted.comments} ${omitted.comments === 1 ? "comment" : "comments"}`
			: null,
		omitted.activities > 0
			? `${omitted.activities} history ${omitted.activities === 1 ? "entry" : "entries"}`
			: null,
		omitted.relations > 0
			? `${omitted.relations} ${omitted.relations === 1 ? "relation" : "relations"}`
			: null,
		omitted.signals > 0
			? `${omitted.signals} ${omitted.signals === 1 ? "signal" : "signals"}`
			: null,
	].filter((part): part is string => part !== null);
	return (
		`This export leaves out ${parts.join(", ")} because their contents are protected. ` +
		"They are respondent feedback a portable copy must not carry, and nothing in this file " +
		"names them."
	);
}

/** The tables of a replica as an export source. Proposals are not exported. */
export function exportSourceFrom(
	state: SyncState,
	workspace: { slug: string; name: string },
): ExportSource {
	return {
		workspace,
		teams: [...state.teams.values()],
		sources: [...state.sources.values()],
		signals: [...state.signals.values()],
		statuses: [...state.statuses.values()],
		members: [...state.members.values()],
		labels: [...state.labels.values()],
		projects: [...state.projects.values()],
		projectUpdates: [...state.projectUpdates.values()],
		cycles: [...state.cycles.values()],
		issues: [...state.issues.values()],
		// The replica holds the classification on every issue it knows, slim archived rows too.
		protectedIssueIds: new Set(
			[...state.issues.values()].filter((issue) => issue.outboundExcluded).map((issue) => issue.id),
		),
		comments: [...state.comments.values()],
		activities: [...state.activities.values()],
		relations: [...state.relations.values()],
	};
}

/** The slice of the workspace an export holds: all of it, or one team's issues. */
interface Slice {
	teams: Team[];
	/** The statuses of the slice's teams, removed ones too, as history still names them. */
	statuses: WorkflowStatus[];
	statusesById: Map<string, WorkflowStatus>;
	members: Member[];
	labels: Label[];
	projects: Project[];
	projectUpdates: ProjectUpdate[];
	/** The cycles of the slice's teams, so every issue's cycle is in the file. */
	cycles: Cycle[];
	issues: ActiveIssue[];
	/** The slice's archived issues whole, from the server. Empty when it was not asked. */
	archived: Issue[];
	/** How many archived issues the replica has in the slice that the export leaves out. */
	archivedLeftOut: number;
	comments: Comment[];
	activities: Activity[];
	/** Relations between two issues of the slice, so both ends are in the file. */
	relations: IssueRelation[];
	/** What the slice omitted for protected issues, per kind. All zero when nothing is protected. */
	omitted: Omissions;
	protectedIds: ReadonlySet<string>;
	teamsById: Map<string, Team>;
	membersById: Map<string, Member>;
	labelsById: Map<string, Label>;
	projectsById: Map<string, Project>;
	/** Every issue, whatever the slice, so a parent in another team still has its key. */
	issuesById: Map<string, SyncedIssue>;
}

function sliceOf(source: ExportSource, teamId: string | null): Slice {
	const teams = [...source.teams].sort((a, b) => a.key.localeCompare(b.key));
	const teamsById = new Map(teams.map((team) => [team.id, team]));
	const rank = new Map(teams.map((team, index) => [team.id, index]));
	const all = [...source.issues];
	const inSlice = (issue: { teamId: string }) => teamId === null || issue.teamId === teamId;
	type Numbered = { teamId: string; number: number };
	const byTeamAndNumber = (a: Numbered, b: Numbered) =>
		(rank.get(a.teamId) ?? Number.MAX_SAFE_INTEGER) -
			(rank.get(b.teamId) ?? Number.MAX_SAFE_INTEGER) || a.number - b.number;
	// The server's archived issues are the ones exported as archived, even one the replica has not
	// heard was archived yet: each issue is in the file once.
	const protectedIds = source.protectedIssueIds ?? new Set<string>();
	const archivedAll = (source.archived?.issues ?? []).filter(inSlice).sort(byTeamAndNumber);
	const archived = archivedAll.filter((issue) => !protectedIds.has(issue.id));
	const archivedIds = new Set(archivedAll.map((issue) => issue.id));
	const activeAll = all.filter(
		(issue): issue is ActiveIssue =>
			inSlice(issue) && isActiveIssue(issue) && !archivedIds.has(issue.id),
	);
	// Restored on the server while the replica still held them archived: whole from the server,
	// unless the replica has them whole by now.
	const activeIds = new Set(activeAll.map((issue) => issue.id));
	const restoredAll = (source.restored?.issues ?? []).filter(
		(issue): issue is ActiveIssue =>
			inSlice(issue) &&
			issue.archivedAt === null &&
			!archivedIds.has(issue.id) &&
			!activeIds.has(issue.id),
	);
	const active = activeAll.filter((issue) => !protectedIds.has(issue.id));
	const restored = restoredAll.filter((issue) => !protectedIds.has(issue.id));
	const omitted = { ...NO_OMISSIONS };
	const omittedIssueIds = new Set(
		[
			...activeAll.filter((issue) => protectedIds.has(issue.id)),
			...restoredAll.filter((issue) => protectedIds.has(issue.id)),
			...archivedAll.filter((issue) => protectedIds.has(issue.id)),
		].map((issue) => issue.id),
	);
	// Offline, a protected issue the replica holds only slim, archived, is just as protected: it
	// is counted here once, and the unavailable-archive count below never mistakes it for an
	// ordinary one the server could still send.
	for (const issue of all) {
		if (
			!isActiveIssue(issue) &&
			inSlice(issue) &&
			protectedIds.has(issue.id) &&
			!omittedIssueIds.has(issue.id)
		)
			omittedIssueIds.add(issue.id);
	}
	omitted.issues = omittedIssueIds.size;
	const issues = [...active, ...restored].sort(byTeamAndNumber);
	const archivedLeftOut = source.archived ? 0 : archivedInExport(source, teamId);
	const issueIds = new Set([...issues, ...archived].map((issue) => issue.id));
	const members = [...source.members];
	const labels = [...source.labels];
	const projects = [...source.projects];
	const statuses = [...source.statuses]
		.filter((status) => teamId === null || status.teamId === teamId)
		.sort(
			(a, b) =>
				(rank.get(a.teamId) ?? Number.MAX_SAFE_INTEGER) -
					(rank.get(b.teamId) ?? Number.MAX_SAFE_INTEGER) || compareStatuses(a, b),
		);
	return {
		teams,
		statuses,
		statusesById: new Map(statuses.map((status) => [status.id, status])),
		members,
		labels,
		projects,
		projectUpdates: [...(source.projectUpdates ?? [])].sort((a, b) => a.createdAt - b.createdAt),
		cycles: [...source.cycles]
			.filter((cycle) => teamId === null || cycle.teamId === teamId)
			.sort(
				(a, b) =>
					(rank.get(a.teamId) ?? Number.MAX_SAFE_INTEGER) -
						(rank.get(b.teamId) ?? Number.MAX_SAFE_INTEGER) || a.number - b.number,
			),
		issues,
		archived,
		archivedLeftOut,
		comments: unique([
			...source.comments,
			...(source.archived?.comments ?? []),
			...(source.restored?.comments ?? []),
		])
			.filter((comment) => {
				if (issueIds.has(comment.issueId)) return true;
				if (omittedIssueIds.has(comment.issueId)) omitted.comments += 1;
				return false;
			})
			.sort((a, b) => a.createdAt - b.createdAt),
		activities: unique([
			...source.activities,
			...(source.archived?.activities ?? []),
			...(source.restored?.activities ?? []),
		])
			.filter((activity) => {
				if (issueIds.has(activity.issueId)) {
					// An ordinary issue's own entry can still name a protected one through the
					// structured references history keeps: a parent change's from/to and a
					// relation's other side. The entry is dropped with the reference; prose a
					// member wrote is outside this rule.
					if (referencesProtected(activity.change, protectedIds)) {
						omitted.activities += 1;
						return false;
					}
					return true;
				}
				if (omittedIssueIds.has(activity.issueId)) omitted.activities += 1;
				return false;
			})
			.sort((a, b) => a.createdAt - b.createdAt),
		relations: [...source.relations]
			.filter((relation) => {
				if (issueIds.has(relation.issueId) && issueIds.has(relation.relatedIssueId)) return true;
				// Counted as omitted only when both ends would have been in the file but for the
				// protection: a relation reaching outside the slice was never this export's.
				if (
					(omittedIssueIds.has(relation.issueId) || omittedIssueIds.has(relation.relatedIssueId)) &&
					(issueIds.has(relation.issueId) || omittedIssueIds.has(relation.issueId)) &&
					(issueIds.has(relation.relatedIssueId) || omittedIssueIds.has(relation.relatedIssueId))
				)
					omitted.relations += 1;
				return false;
			})
			.sort((a, b) => a.createdAt - b.createdAt),
		omitted,
		protectedIds,
		teamsById,
		membersById: new Map(members.map((member) => [member.id, member])),
		labelsById: new Map(labels.map((label) => [label.id, label])),
		projectsById: new Map(projects.map((project) => [project.id, project])),
		issuesById: new Map([...all, ...restored, ...archived].map((issue) => [issue.id, issue])),
	};
}

/** Rows by id, the first of each: a comment can be in the replica and in the server's answer. */
function unique<T extends { id: string }>(rows: T[]): T[] {
	const seen = new Set<string>();
	return rows.filter((row) => !seen.has(row.id) && seen.add(row.id));
}

/**
 * Whether a structured history entry names a protected issue: a parent change's old or new
 * parent, or the other side of a relation, recorded on both issues. User-authored prose — a
 * comment's text, a title — is not a structured reference and stays outside this rule.
 */
function referencesProtected(
	change: Activity["change"],
	protectedIds: ReadonlySet<string>,
): boolean {
	if (change.type === "parent")
		return (
			(change.from !== null && protectedIds.has(change.from)) ||
			(change.to !== null && protectedIds.has(change.to))
		);
	if (change.type === "relation") return protectedIds.has(change.issueId);
	return false;
}

/**
 * How many of a slice's issues the replica holds archived, slim: an export needs the server for
 * them. Zero, it is complete from the replica alone.
 */
export function archivedInExport(source: ExportSource, teamId: string | null = null): number {
	// A protected slim row is never "available online instead": it is omitted either way, so the
	// count of what exporting online would still add leaves it out.
	return [...source.issues].filter(
		(issue) =>
			!isActiveIssue(issue) &&
			(teamId === null || issue.teamId === teamId) &&
			!source.protectedIssueIds?.has(issue.id),
	).length;
}

/**
 * The issues of a slice the replica holds archived that the server's archive does not list:
 * restored on the server, or deleted, before the replica heard. An export asks for each
 * (`fetchMissingArchived`) rather than leaving it out without a word.
 */
export function archivedNotListed(
	source: ExportSource,
	archived: ArchivedIssues,
	teamId: string | null = null,
): string[] {
	const listed = new Set(archived.issues.map((issue) => issue.id));
	return [...source.issues]
		.filter(
			(issue) =>
				!isActiveIssue(issue) &&
				(teamId === null || issue.teamId === teamId) &&
				!listed.has(issue.id) &&
				// A protected row is omitted either way: nothing is missing for it.
				!source.protectedIssueIds?.has(issue.id),
		)
		.map((issue) => issue.id);
}

/** What a JSON export made without the server says about the archived issues it left out. */
export function archivedLeftOutNote(count: number): string {
	return (
		`${count} archived ${count === 1 ? "issue is" : "issues are"} not in this export. ` +
		"This browser keeps only a short record of archived issues, and the rest is on the server, " +
		"which did not send it for this export. Export again while online to include them."
	);
}

// CSV

/**
 * A cell that starts with one of these is a formula to a spreadsheet, and members and agents can
 * write any text. A leading quote makes it text; the importer strips that quote again.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

function csvCell(value: string): string {
	const text = FORMULA_START.test(value) ? `'${value}` : value;
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Excel and friends read a file as UTF-8 only when it starts with a byte order mark. */
const BYTE_ORDER_MARK = "﻿";

/**
 * One row per issue, by team and number, as RFC 4180 CSV with a byte order mark. People are their
 * email, labels their names joined with ", ", dates `YYYY-MM-DD` and timestamps ISO 8601 in UTC.
 * Pass `teamId` for one team's issues. Archived issues follow, whole, when `archived` has them;
 * without it they are left out.
 */
export function issuesToCsv(source: ExportSource, teamId: string | null = null): string {
	const slice = sliceOf(source, teamId);
	const rows: string[][] = [[...CSV_COLUMNS]];
	for (const issue of [...slice.issues, ...slice.archived]) {
		const team = slice.teamsById.get(issue.teamId);
		rows.push([
			issueKey(team, issue),
			issue.title,
			issue.description ?? "",
			team?.name ?? "",
			statusOf(slice.statusesById, issue).name,
			PRIORITY_META[issue.priority].label,
			emailOf(slice, issue.assigneeId),
			emailOf(slice, issue.creatorId),
			(issue.projectId && slice.projectsById.get(issue.projectId)?.name) || "",
			parentKey(slice, issue.parentId),
			issue.labelIds
				.map((id) => slice.labelsById.get(id)?.name)
				.filter((name): name is string => name !== undefined)
				.join(", "),
			issue.startDate ?? "",
			issue.dueDate ?? "",
			issue.estimate === null ? "" : String(issue.estimate),
			new Date(issue.createdAt).toISOString(),
			new Date(issue.updatedAt).toISOString(),
		]);
	}
	return BYTE_ORDER_MARK + rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

function parentKey(slice: Slice, id: string | null): string {
	// A protected parent is not in the file, and its key must not be either.
	if (id && slice.protectedIds.has(id)) return "";
	const parent = id ? slice.issuesById.get(id) : undefined;
	return parent ? issueKey(slice.teamsById.get(parent.teamId), parent) : "";
}

function emailOf(slice: Slice, id: string | null): string {
	return (id && slice.membersById.get(id)?.email) || "";
}

// JSON

/**
 * The whole export as one document, in the protocol's entity shapes. Teams, members, labels and
 * projects stay whole when `teamId` limits the issues, so every reference resolves; cycles and
 * statuses are the team's.
 */
/**
 * A team as a portable export has always carried it: without who follows its intake, whether
 * its ways in are on, or the keys those ways once replicated. The legacy key fields cannot
 * appear on a current row, but a fixture or a file of the old shape may still have them, so
 * they are filtered by name rather than by type.
 */
function portableTeam(row: Team): Omit<Team, "intakeFollowers" | "intakeForm" | "intakeEmail"> {
	const {
		intakeFollowers: _followers,
		intakeForm: _form,
		intakeEmail: _email,
		...team
	} = row as Team & { intakeFormKey?: unknown; intakeEmailKey?: unknown };
	delete (team as Record<string, unknown>).intakeFormKey;
	delete (team as Record<string, unknown>).intakeEmailKey;
	delete (team as Record<string, unknown>).intakeFormKeyHash;
	delete (team as Record<string, unknown>).intakeEmailKeyHash;
	return team;
}

export function workspaceToJson(
	source: ExportSource,
	teamId: string | null = null,
	exportedAt = new Date(),
): string {
	const slice = sliceOf(source, teamId);
	const sources = (source.sources ?? []).filter((row) => teamId === null || row.teamId === teamId);
	const ids = new Set(sources.map((row) => row.id));
	// A signal filed under a protected issue goes with it: its subject and progress are the
	// respondent's issue's shadow. One under an ordinary issue stays.
	const signals = (source.signals ?? []).filter((row) => {
		if (!ids.has(row.sourceId)) return false;
		if (row.issueId && slice.protectedIds.has(row.issueId)) {
			slice.omitted.signals += 1;
			return false;
		}
		return true;
	});
	// An ordinary issue's parent or signal reference must not name a protected one. Relations are
	// already gone with the issue; the parent id on the row itself is blanked here, and the CSV's
	// parent column through `parentKey`.
	const portableIssue = <T extends { parentId: string | null }>(issue: T): T =>
		issue.parentId && slice.protectedIds.has(issue.parentId) ? { ...issue, parentId: null } : issue;
	const notes = [
		...(slice.archivedLeftOut > 0 ? [archivedLeftOutNote(slice.archivedLeftOut)] : []),
		...(Object.values(slice.omitted).some((count) => count > 0)
			? [omissionsNote(slice.omitted)]
			: []),
	];
	return JSON.stringify(
		{
			format: EXPORT_FORMAT,
			version: EXPORT_VERSION,
			exportedAt: exportedAt.toISOString(),
			workspace: { slug: source.workspace.slug, name: source.workspace.name },
			// The export's shape is the portable one it always had: nothing of a team's ways in
			// travels — not who follows the intake, not whether one is on, and none of the keys a
			// row persisted before they left the protocol could still carry.
			teams: slice.teams.map((row) => portableTeam(row)),
			sources: sources.map((row) => v.parse(exportedSource, row)),
			signals: signals.map((row) => v.parse(exportedSignal, row)),
			statuses: slice.statuses,
			members: slice.members.map(({ id, name, email, role }) => ({ id, name, email, role })),
			labels: slice.labels,
			projects: slice.projects,
			projectUpdates: slice.projectUpdates,
			cycles: slice.cycles,
			issues: slice.issues.map(({ undoFieldVersions: _, ...issue }) => ({
				...portableIssue(issue),
				key: issueKey(slice.teamsById.get(issue.teamId), issue),
			})),
			// Whole, from the server. Never left out without a word: `notes` says so when they are.
			archivedIssues: slice.archived.map(({ undoFieldVersions: _, ...issue }) => ({
				...portableIssue(issue),
				key: issueKey(slice.teamsById.get(issue.teamId), issue),
			})),
			notes,
			comments: slice.comments,
			activities: slice.activities.map(({ undoVersion: _, ...activity }) => activity),
			relations: slice.relations,
			// Boards travel only in a whole-workspace export: they belong to no team, and a team's
			// export is about the team's issues.
			...(teamId === null && source.statusBoards?.length
				? { statusBoards: source.statusBoards }
				: {}),
		},
		null,
		"\t",
	);
}

// Download

export type ExportFormat = "csv" | "json";

/** `acme-2026-10-30.csv`, or `acme-eng-2026-10-30.json` for one team. `day` is `YYYY-MM-DD`. */
export function exportFileName(
	slug: string,
	teamKey: string | null,
	day: string,
	format: ExportFormat,
): string {
	return [slug, teamKey?.toLowerCase(), day].filter(Boolean).join("-") + `.${format}`;
}

/** Saves text as a file through the browser's download. */
export function downloadText(fileName: string, text: string, format: ExportFormat): void {
	const type = format === "csv" ? "text/csv;charset=utf-8" : "application/json";
	const url = URL.createObjectURL(new Blob([text], { type }));
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	document.body.appendChild(link);
	link.click();
	link.remove();
	// Revoked later: some browsers start the download after the click returns.
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
