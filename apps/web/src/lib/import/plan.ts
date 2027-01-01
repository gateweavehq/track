import {
	type Activity,
	type Comment,
	cleanText,
	compareStatuses,
	cutText,
	defaultStatuses,
	type IssuePriority,
	type IssueRelation,
	isActiveIssue,
	isClosedCategory,
	type Label,
	liveStatuses,
	MAX_LABELS_PER_ISSUE,
	MAX_STATUSES_PER_TEAM,
	type Member,
	type MutationInput,
	type Project,
	type ProjectHealth,
	type ProjectStatus,
	type ProjectUpdate,
	type RelationType,
	type RestoreCounts,
	type SourceRestore,
	type StatusCategory,
	type SyncedIssue,
	statusId,
	statusKeyFor,
	type Team,
	type WorkflowStatus,
} from "@gateweave/track-protocol";
import { calendarDate, mutationSchema } from "@gateweave/track-protocol/valibot";
import type { SyncState } from "@gateweave/track-sync-client";
import { generateKeyBetween } from "fractional-indexing";
import * as v from "valibot";
import { defaultLabelColor, findLabelByName } from "#/lib/labels";

// Importing issues from another tracker. Each importer (CSV, JSON, GitHub, Linear) reads its source
// into an `ImportSource`; everything after that is shared here: matching labels, projects and
// people, and turning the source into the same mutations people make, sent at a pace the sync
// client keeps up with. Source restoration follows the mutation acknowledgements.

type SignalDrops = {
	repeatedIssue: number;
	invalid: number;
	outsideFile: number;
	otherTeam: number;
	alreadyLinked: number;
	overLimit: number;
};

/** What an importer read: issues in the shape Track needs, with names where Track has ids. */
export interface ImportSource {
	/** Where the issues came from, for notes in the imported text: "GitHub", "Linear", "CSV". */
	name: string;
	issues: ImportedIssue[];
	sources?: (SourceRestore & { drops: SignalDrops; settingsTooLarge: boolean } & Pick<
			ImportedIssue,
			"team"
		>)[];
	/** Colors for labels the source names (`#rrggbb`), where it has them, by name in any case. */
	labelColors?: ReadonlyMap<string, string>;
	/** What the source says about the projects its issues name, for those that get created. */
	projects?: ImportedProject[];
	/** Relations between issues of this import. */
	relations?: ImportedRelation[];
	/**
	 * Each team's own statuses, by the team's key, where the source has teams with statuses (a
	 * Track export). When the import keeps the source's teams, those its team lacks are added.
	 */
	teamStatuses?: ReadonlyMap<string, readonly ImportedWorkflowStatus[]>;
	/** Status boards the export carried (AGT-363): restored whole after the mutations. */
	statusBoards?: { key: string }[];
	/** What the importer could not read, said on the review screen. */
	notes?: string[];
}

export interface ImportedIssue {
	/**
	 * Stable across runs of the same import, such as `github:123456#42`. The issue's id in Track is
	 * made from it, so running an import again skips what it brought in before.
	 */
	sourceId: string;
	/**
	 * For a source whose numbers are the file's own, such as a spreadsheet: other ids the same
	 * row may go by, so that two files' rows of one number are two issues.
	 */
	identity?: {
		/** `sourceId` with the title: what a second row of the same number gets. */
		titled: string;
		/** `sourceId` holds when the row was created, which by itself tells rows apart. */
		dated: boolean;
		/** Ids an earlier import of the same row may have used. */
		aliases: string[];
	};
	title: string;
	description: string | null;
	status: ImportedStatus;
	priority: IssuePriority;
	/** Label names. Missing labels are created. */
	labels: string[];
	/** Matched to a member by email, then by name. Unmatched, the name is kept in the text. */
	assignee: ImportedPerson | null;
	/** A project's name. Missing projects are created. */
	project: string | null;
	/** The `sourceId` of the parent, when the parent is in the same import. */
	parentSourceId: string | null;
	/**
	 * The team the source keeps the issue in, where it has teams. Used when the import keeps the
	 * source's teams: matched by key, else created.
	 */
	team?: { key: string; name: string } | null;
	startDate: string | null;
	dueDate: string | null;
	estimate: number | null;
	/** When the issue was opened in the source (epoch ms). */
	createdAt: number | null;
	/** The issue in the source, linked from the imported text. */
	url: string | null;
	/** How the source refers to the issue, such as `acme/api#42`. */
	reference: string | null;
	comments: ImportedComment[];
	/**
	 * Archived in the source (a Track export). It is archived here too, after its comments and
	 * relations are in, when the status it gets closes it; otherwise it stays in lists.
	 */
	archived?: boolean;
}

/**
 * A status as the source has it. Each team in Track has its own statuses: the issue gets the
 * team's status of the same name, else the team's first of the same category.
 */
export interface ImportedStatus {
	name: string;
	category: StatusCategory;
}

/** One of a source team's statuses, as a Track export has it. */
export interface ImportedWorkflowStatus {
	key: string;
	name: string;
	category: StatusCategory;
	color: string | null;
	sortOrder: string;
}

export interface ImportedPerson {
	/** A name or a username, as the source shows it. */
	name: string;
	email: string | null;
}

export interface ImportedProject {
	name: string;
	description: string | null;
	status: ProjectStatus;
	lead: ImportedPerson | null;
	targetDate: string | null;
	/** How it went, oldest first, where the source keeps that (a Track export). */
	updates?: ImportedProjectUpdate[];
}

/** A post on how a project was going. It becomes the importer's, so the text says who wrote it. */
export interface ImportedProjectUpdate {
	sourceId: string;
	health: ProjectHealth;
	body: string;
	author: string | null;
	createdAt: number | null;
}

export interface ImportedRelation {
	sourceId: string;
	type: RelationType;
	/** The `sourceId`s of the two issues, in the order `IssueRelation` keeps them. */
	issueSourceId: string;
	relatedIssueSourceId: string;
}

export interface ImportedComment {
	sourceId: string;
	body: string;
	/** Who wrote it in the source. The comment is the importer's, so the text says so. */
	author: string | null;
	createdAt: number | null;
}

/** What an importer that reads from another service's API takes, besides the source. */
export interface ReadOptions {
	/** Stands in for the global `fetch` in tests. */
	fetch?: typeof fetch;
	signal?: AbortSignal;
	onProgress?: (read: { issues: number; comments: number }) => void;
}

/** The part of a workspace an import reads, to match names and skip what is there. */
export interface ImportTarget {
	sources?: Iterable<{ id: string }>;
	/** Archived ones as their slim rows: enough to skip what an earlier run brought in. */
	issues: ReadonlyMap<string, SyncedIssue>;
	comments: ReadonlyMap<string, Comment>;
	relations: ReadonlyMap<string, IssueRelation>;
	/** The history of the issues that are not archived, which says whether one was restored. */
	history?: ReadonlyMap<string, Activity>;
	/** Updates an earlier run brought in are skipped. */
	projectUpdates?: ReadonlyMap<string, ProjectUpdate>;
	teams: Iterable<Team>;
	statuses: Iterable<WorkflowStatus>;
	labels: Iterable<Label>;
	projects: Iterable<Project>;
	members: Iterable<Member>;
}

export function importTargetFrom(state: SyncState): ImportTarget {
	return {
		sources: state.sources.values(),
		issues: state.issues,
		comments: state.comments,
		relations: state.relations,
		history: state.activities,
		projectUpdates: state.projectUpdates,
		teams: state.teams.values(),
		statuses: state.statuses.values(),
		labels: state.labels.values(),
		projects: state.projects.values(),
		members: state.members.values(),
	};
}

export interface ImportPlan {
	sources: (SourceRestore & { drops: SignalDrops })[];
	presentSources: number;
	missingTeams: number;
	largeSettings: number;
	repeatedNotes: string[];
	/**
	 * In the order they must be sent: each issue after the team, labels and project it needs and
	 * after its parent, followed by its comments; then the relations between them.
	 */
	mutations: MutationInput[];
	issues: number;
	comments: number;
	relations: number;
	/** Of the issues, how many are archived once they are in. */
	archived: number;
	/** Updates of the projects the import brings issues into or matches. */
	projectUpdates: number;
	/** Issues, comments, relations and project updates an earlier run imported. */
	skipped: number;
	newTeams: string[];
	/** Statuses added to teams, as `Name (KEY)`, the key being the team's. */
	newStatuses: string[];
	newLabels: string[];
	newProjects: string[];
}

export interface ImportOptions {
	/**
	 * Puts each issue in the team the source keeps it in, matched by key or created, instead of
	 * the one team, and adds the statuses that team has in the source and lacks here (only admins
	 * import, and only admins add statuses). Issues the source puts in no team still go to that one.
	 */
	keepTeams?: boolean;
	/** The importer's time zone, which the teams the import creates take. */
	timeZone?: string;
}

/** The id an imported item gets in Track: the same for the same source item, every time. */
export async function importId(sourceId: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sourceId));
	const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0"));
	return `import-${hex.join("").slice(0, 32)}`;
}

/** Turns what an importer read into the mutations that bring it into `teamId`. */
export async function planImport(
	source: ImportSource,
	target: ImportTarget,
	teamId: string,
	{ keepTeams = false, timeZone }: ImportOptions = {},
): Promise<ImportPlan> {
	const mutations: MutationInput[] = [];
	const teams = [...target.teams];
	const statuses = [...target.statuses];
	const labels = [...target.labels];
	const projects = [...target.projects];
	// Someone who left the workspace cannot be assigned.
	const members = [...target.members].filter((member) => member.removedAt === null);
	const newTeams: string[] = [];
	const newStatuses: string[] = [];
	const newLabels: string[] = [];
	const newProjects: string[] = [];

	const teamIds = new Map<string, string>();
	const teamFor = (issue: Pick<ImportedIssue, "team">) => {
		if (!keepTeams) return teamId;
		if (!issue.team) return null;
		const key = issue.team.key.trim().toUpperCase();
		const cached = teamIds.get(key);
		if (cached) return cached;
		const known = teams.find((team) => team.key.toUpperCase() === key)?.id;
		if (known) {
			teamIds.set(key, known);
			addStatuses(known, key);
			return known;
		}
		const id = crypto.randomUUID();
		// Cleaned before the check below, which would otherwise refuse a NUL or half an emoji.
		const name = cutText(cleanText(issue.team.name).trim(), 64).trim() || key;
		const create: MutationInput = {
			name: "team.create",
			args: { id, key, name, ...(timeZone && { timeZone }) },
		};
		// A key the server would refuse sends the issue to the one team instead.
		if (!v.safeParse(mutationSchema, create).success) return null;
		mutations.push(create);
		newTeams.push(`${name} (${key})`);
		teamIds.set(key, id);
		// The server gives a new team the built-in statuses.
		statuses.push(...defaultStatuses(id, 0));
		addStatuses(id, key);
		return id;
	};

	// The source team's live statuses that the team here lacks, by name or by key (a renamed
	// status is still the same one), in the source's order and each after the one it follows
	// there. Statuses the source removed stay out: their issues already moved.
	const sourceStatuses = new Map(
		[...(source.teamStatuses ?? [])].map(([key, list]) => [key.trim().toUpperCase(), list]),
	);
	const addStatuses = (teamId: string, key: string) => {
		const wanted = [...(sourceStatuses.get(key) ?? [])].sort(compareStatuses);
		const own = () => liveStatuses(statuses.filter((status) => status.teamId === teamId));
		// Every key the team has used, removed ones included, as the server never reuses one.
		const taken = new Set(
			statuses.filter((status) => status.teamId === teamId).map((status) => status.key),
		);
		const matchOf = (status: ImportedWorkflowStatus) => {
			const name = status.name.trim().toLowerCase();
			return own().find((here) => here.name.toLowerCase() === name || here.key === status.key);
		};
		let previous: WorkflowStatus | undefined;
		for (const status of wanted) {
			const match = matchOf(status);
			if (match) {
				previous = match;
				continue;
			}
			const live = own();
			if (live.length >= MAX_STATUSES_PER_TEAM) break;
			const sameCategory = live.filter((here) => here.category === status.category);
			const after = previous?.category === status.category ? previous.sortOrder : null;
			const before =
				sameCategory.find((here) => after === null || here.sortOrder > after)?.sortOrder ?? null;
			const name = cleanText(status.name).trim();
			const statusKey = taken.has(status.key) ? statusKeyFor(name, taken) : status.key;
			const create: MutationInput = {
				name: "status.create",
				args: {
					teamId,
					key: statusKey,
					name,
					category: status.category,
					color: status.color,
					sortOrder: generateKeyBetween(after, before),
				},
			};
			const parsed = v.safeParse(mutationSchema, create);
			// A status the server would refuse leaves its issues to the nearest one of its kind.
			if (!parsed.success || parsed.output.name !== "status.create") continue;
			mutations.push(parsed.output);
			const added: WorkflowStatus = {
				...parsed.output.args,
				id: statusId(teamId, statusKey),
				createdAt: 0,
				updatedAt: 0,
				removedAt: null,
			};
			statuses.push(added);
			taken.add(statusKey);
			newStatuses.push(`${name} (${key})`);
			previous = added;
		}
	};

	const isClosed = (teamId: string, key: string | undefined) => {
		const status = statuses.find((known) => known.teamId === teamId && known.key === key);
		return status !== undefined && isClosedCategory(status.category);
	};

	const statusFor = (teamId: string, wanted: ImportedStatus): string | undefined => {
		const own = liveStatuses(statuses.filter((status) => status.teamId === teamId));
		const name = wanted.name.trim().toLowerCase();
		return (
			own.find((status) => status.name.toLowerCase() === name) ??
			own.find((status) => status.category === wanted.category)
		)?.key;
	};

	const colors = new Map(
		[...(source.labelColors ?? [])].map(([name, color]) => [name.trim().toLowerCase(), color]),
	);
	const labelIds = new Map<string, string>();
	const labelId = (name: string) => {
		const folded = name.trim().toLowerCase();
		const known = labelIds.get(folded) ?? findLabelByName(labels, name)?.id;
		if (known) {
			labelIds.set(folded, known);
			return known;
		}
		const id = crypto.randomUUID();
		const trimmed = cutText(name.trim(), 64);
		const sourceColor = colors.get(folded)?.toLowerCase();
		const color =
			sourceColor && /^#[0-9a-f]{6}$/.test(sourceColor) ? sourceColor : defaultLabelColor(trimmed);
		mutations.push({ name: "label.create", args: { id, name: trimmed, color } });
		newLabels.push(trimmed);
		labelIds.set(folded, id);
		return id;
	};

	const projectIds = new Map<string, string>();
	const projectId = (name: string) => {
		const folded = name.trim().toLowerCase();
		const known =
			projectIds.get(folded) ??
			projects.find((project) => project.name.toLowerCase() === folded)?.id;
		if (known) {
			projectIds.set(folded, known);
			return known;
		}
		const id = crypto.randomUUID();
		const trimmed = cutText(name.trim(), 64);
		const about = source.projects?.find((project) => project.name.trim().toLowerCase() === folded);
		const lead = about?.lead ? findMember(members, about.lead) : null;
		mutations.push({
			name: "project.create",
			args: {
				id,
				name: trimmed,
				description: cutText(about?.description?.trim() ?? "", 100_000) || null,
				status: about?.status ?? "planned",
				leadId: lead?.id ?? null,
				targetDate: validDate(about?.targetDate ?? null),
			},
		});
		newProjects.push(trimmed);
		projectIds.set(folded, id);
		return id;
	};

	const own = await ownSourceIds(source.issues, target.issues);
	const idOf = new Map<ImportedIssue, string>();
	// What parents and relations name: the last row of each source id.
	const ids = new Map<string, string>();
	for (const issue of source.issues) {
		const id = await importId(own.get(issue) ?? issue.sourceId);
		idOf.set(issue, id);
		ids.set(issue.sourceId, id);
	}

	let issues = 0;
	let comments = 0;
	let relations = 0;
	let skipped = 0;
	const plannedIssueIds = new Set<string>();
	let repeatedIssues = 0;
	const toArchive: string[] = [];
	// Issues an earlier run brought in that are still to be archived, and how many of `toArchive`
	// come before the last one it did archive.
	const restored = new Set<string>();
	for (const { issueId, change } of target.history?.values() ?? []) {
		if (change.type === "archived") restored.add(issueId);
	}
	let archivedThrough = 0;
	const stillOpen = new Set<string>();
	let sortOrder = lastSortOrder(target.issues.values());
	for (const issue of inImportOrder(source.issues)) {
		const id = idOf.get(issue);
		if (!id) continue;
		const here = target.issues.get(id);
		// A second row of one id: its comments would take the first one's ids.
		if (plannedIssueIds.has(id)) {
			repeatedIssues++;
			continue;
		}
		if (here) {
			skipped++;
			plannedIssueIds.add(id);
			// A run that stopped leaves the last step, archiving, undone.
			if (issue.archived && here.archivedAt !== null) archivedThrough = toArchive.length;
			else if (
				issue.archived &&
				!restored.has(id) &&
				!("intake" in here && here.intake) &&
				isClosed(here.teamId, here.status)
			) {
				toArchive.push(id);
				stillOpen.add(id);
			}
		} else {
			const assignee = issue.assignee ? findMember(members, issue.assignee) : null;
			const parentId = issue.parentSourceId ? (ids.get(issue.parentSourceId) ?? null) : null;
			sortOrder = generateKeyBetween(sortOrder, null);
			const issueTeamId = teamFor(issue) ?? teamId;
			const status = statusFor(issueTeamId, issue.status);
			mutations.push({
				name: "issue.create",
				args: {
					id,
					teamId: issueTeamId,
					title: oneLine(issue.title) || "Untitled",
					description: describe(
						issue,
						source.name,
						assignee ? null : (issue.assignee?.name ?? null),
					),
					// Without a match the issue gets the team's first status.
					...(status !== undefined && { status }),
					priority: issue.priority,
					assigneeId: assignee?.id ?? null,
					projectId: issue.project?.trim() ? projectId(issue.project) : null,
					parentId,
					startDate: validDate(issue.startDate),
					dueDate: validDate(issue.dueDate),
					estimate: validEstimate(issue.estimate),
					labelIds: [...new Set(issue.labels.filter((name) => name.trim()).map(labelId))].slice(
						0,
						MAX_LABELS_PER_ISSUE,
					),
					sortOrder,
					...(issue.createdAt !== null && { createdAt: issue.createdAt }),
				},
			});
			plannedIssueIds.add(id);
			issues++;
			// Only a closed issue can be archived. Without a status of its own it gets the team's
			// first, which is open.
			if (issue.archived && isClosed(issueTeamId, status)) toArchive.push(id);
		}
		for (const comment of [...issue.comments].sort(byCreation)) {
			// A row that goes by another id of its own takes its comments along.
			const rowId = own.get(issue) ?? issue.sourceId;
			const commentId = await importId(
				rowId !== issue.sourceId && comment.sourceId.startsWith(issue.sourceId)
					? rowId + comment.sourceId.slice(issue.sourceId.length)
					: comment.sourceId,
			);
			if (target.comments.has(commentId)) {
				skipped++;
				continue;
			}
			const body = commentText(comment, source.name);
			if (!body) continue;
			mutations.push({
				name: "comment.create",
				args: {
					id: commentId,
					issueId: id,
					body,
					...(comment.createdAt !== null && { createdAt: comment.createdAt }),
				},
			});
			comments++;
		}
	}
	// The updates of the projects this import's issues are in, once those projects exist. A
	// project no imported issue names is not brought in, so neither are its updates.
	let projectUpdates = 0;
	for (const about of source.projects ?? []) {
		if (!about.updates?.length) continue;
		const folded = about.name.trim().toLowerCase();
		const id =
			projectIds.get(folded) ??
			projects.find((project) => project.name.toLowerCase() === folded)?.id;
		if (!id) continue;
		for (const update of [...about.updates].sort(byCreation)) {
			const updateId = await importId(update.sourceId);
			if (target.projectUpdates?.has(updateId)) {
				skipped++;
				continue;
			}
			const body = commentText(update, source.name);
			if (!body) continue;
			mutations.push({
				name: "projectUpdate.create",
				args: {
					id: updateId,
					projectId: id,
					health: update.health,
					body,
					...(update.createdAt !== null && { createdAt: update.createdAt }),
				},
			});
			projectUpdates++;
		}
	}
	// Last, so both issues of each exist.
	for (const relation of source.relations ?? []) {
		const issueId = ids.get(relation.issueSourceId);
		const relatedIssueId = ids.get(relation.relatedIssueSourceId);
		if (!issueId || !relatedIssueId || issueId === relatedIssueId) continue;
		const id = await importId(relation.sourceId);
		if (target.relations.has(id)) {
			skipped++;
			continue;
		}
		mutations.push({
			name: "relation.create",
			args: { id, type: relation.type, issueId, relatedIssueId },
		});
		relations++;
	}
	// An issue of an earlier run that comes before one it archived was reached too: a person has
	// restored it since, and it stays.
	const archiving = toArchive.filter((id, at) => at >= archivedThrough || !stillOpen.has(id));
	// Archived last, once everything that belongs to them is in.
	for (const id of archiving)
		mutations.push({ name: "issue.archive", args: { id, archived: true } });
	const present = new Set(Array.from(target.sources ?? [], (row) => row.id));
	const sources: ImportPlan["sources"] = [];
	let presentSources = 0;
	let missingTeams = 0;
	let largeSettings = 0;
	for (const row of source.sources ?? []) {
		if (present.has(await importId("track-source:" + row.source.id))) {
			presentSources++;
			continue;
		}
		if (row.settingsTooLarge) {
			largeSettings++;
			continue;
		}
		const destinationTeam = teamFor(row);
		if (!destinationTeam) missingTeams++;
		else
			sources.push({
				exportedAt: row.exportedAt,
				source: { ...row.source, teamId: destinationTeam },
				signals: row.signals,
				drops: row.drops,
			});
	}
	return {
		sources,
		presentSources,
		largeSettings,
		repeatedNotes: [
			...(source.notes ?? []),
			...(repeatedIssues
				? [`${repeatedIssues} repeated issue${repeatedIssues === 1 ? "" : "s"} skipped.`]
				: []),
		],
		missingTeams,
		mutations,
		issues,
		comments,
		relations,
		archived: archiving.length,
		projectUpdates,
		skipped,
		newTeams,
		newStatuses,
		newLabels,
		newProjects,
	};
}

/**
 * The source id each row goes by. It is `sourceId`, except for a row with an `identity` whose
 * number another file or another row has taken, or that came in before under another id.
 */
async function ownSourceIds(
	issues: readonly ImportedIssue[],
	existing: ImportTarget["issues"],
): Promise<Map<ImportedIssue, string>> {
	const chosen = new Map<ImportedIssue, string>();
	/** The ids this file's rows have taken, with the title of each. */
	const claimed = new Map<string, string>();
	const take = (issue: ImportedIssue, sourceId: string) => {
		chosen.set(issue, sourceId);
		if (!claimed.has(sourceId)) claimed.set(sourceId, titleOf(issue.title));
	};
	const at = async (sourceId: string) => existing.get(await importId(sourceId));
	const open: { issue: ImportedIssue; there: boolean }[] = [];
	let sameTitle = 0;
	for (const issue of issues) {
		if (!issue.identity) continue;
		let found: string | undefined;
		for (const other of [issue.identity.titled, ...issue.identity.aliases]) {
			if (await at(other)) {
				found = other;
				break;
			}
		}
		const there = await at(issue.sourceId);
		if (!found && there && there.title === titleOf(issue.title) && !claimed.has(issue.sourceId)) {
			found = issue.sourceId;
			sameTitle++;
		}
		if (found) take(issue, found);
		else open.push({ issue, there: there !== undefined });
	}
	// Mostly the same titles under the same numbers: the same file again, some issues renamed since.
	const sameFile = sameTitle > open.filter((row) => row.there).length;
	for (const { issue, there } of open) {
		const { titled, dated } = issue.identity as NonNullable<ImportedIssue["identity"]>;
		const before = claimed.get(issue.sourceId);
		const other =
			before === undefined ? there && !dated && !sameFile : before !== titleOf(issue.title);
		take(issue, other ? titled : issue.sourceId);
	}
	return chosen;
}

const titleOf = (title: string) => oneLine(cleanText(title)) || "Untitled";

/**
 * Oldest first, so numbers follow the source's order, and every parent before its sub-issues,
 * since the server only takes a parent that exists.
 */
function inImportOrder(issues: readonly ImportedIssue[]): ImportedIssue[] {
	const bySource = new Map(issues.map((issue) => [issue.sourceId, issue]));
	// A spreadsheet's rows go by row: two of one id both get here, and the second keeps its own
	// issue or is reported. Elsewhere one id is one issue.
	const placed = new Set<ImportedIssue | string>();
	const markOf = (issue: ImportedIssue) => (issue.identity ? issue : issue.sourceId);
	const ordered: ImportedIssue[] = [];
	const place = (issue: ImportedIssue, path: Set<string>) => {
		if (placed.has(markOf(issue)) || path.has(issue.sourceId)) return;
		path.add(issue.sourceId);
		const parent = issue.parentSourceId ? bySource.get(issue.parentSourceId) : undefined;
		if (parent) place(parent, path);
		if (placed.has(markOf(issue))) return;
		placed.add(markOf(issue));
		ordered.push(issue);
	};
	for (const issue of [...issues].sort(byCreation)) place(issue, new Set());
	return ordered;
}

function byCreation(a: { createdAt: number | null }, b: { createdAt: number | null }): number {
	return (a.createdAt ?? Number.MAX_SAFE_INTEGER) - (b.createdAt ?? Number.MAX_SAFE_INTEGER);
}

/** The last manual order among the issues lists show; archived ones have none in the replica. */
function lastSortOrder(issues: Iterable<SyncedIssue>): string | null {
	let last: string | null = null;
	for (const issue of issues) {
		if (!isActiveIssue(issue)) continue;
		if (last === null || issue.sortOrder > last) last = issue.sortOrder;
	}
	return last;
}

function findMember(members: readonly Member[], person: ImportedPerson): Member | null {
	const email = person.email?.trim().toLowerCase();
	const name = person.name.trim().toLowerCase();
	return (
		(email ? members.find((member) => member.email.toLowerCase() === email) : undefined) ??
		members.find((member) => member.name.toLowerCase() === name) ??
		null
	);
}

/** The description, with a line on where the issue came from and who had it there. */
function describe(issue: ImportedIssue, sourceName: string, unmatched: string | null) {
	const notes: string[] = [];
	if (issue.url) {
		notes.push(`Imported from [${escapeLinkText(issue.reference ?? sourceName)}](${issue.url}).`);
	}
	if (unmatched) notes.push(`Assigned in ${sourceName} to ${unmatched}.`);
	const text = issue.description?.trim() ?? "";
	const footer = notes.length > 0 ? `_${notes.join(" ")}_` : "";
	const description = [text, footer].filter(Boolean).join("\n\n");
	return description ? cutText(description, 100_000) : null;
}

function commentText(
	comment: Pick<ImportedComment, "body" | "author">,
	sourceName: string,
): string {
	const body = comment.body.trim();
	if (!body) return "";
	const byline = comment.author ? `_${comment.author} wrote in ${sourceName}:_\n\n` : "";
	return cutText(`${byline}${body}`, 100_000);
}

function oneLine(text: string): string {
	return cutText(text.replace(/\s+/g, " ").trim(), 512);
}

function escapeLinkText(text: string): string {
	return text.replace(/[\\[\]]/g, (char) => `\\${char}`);
}

function validDate(value: string | null): string | null {
	return value && v.safeParse(calendarDate, value).success ? value : null;
}

function validEstimate(value: number | null): number | null {
	return value !== null && Number.isInteger(value) && value >= 0 && value <= 1000 ? value : null;
}

export interface ImportProgress {
	sourceResult?: string;
	/** Mutations the server has answered. */
	done: number;
	total: number;
	/** Mutations the server refused, with its reasons. */
	failed: { mutation: MutationInput; message: string }[];
}

/**
 * Sends a plan's mutations, keeping a few dozen waiting on the server at a time: every pending
 * mutation is replayed whenever the server's state moves, so thousands at once would slow the
 * whole app. Stops sending when `signal` aborts; running the import again finishes the rest.
 */
export async function runImport(
	mutate: (mutation: MutationInput) => Promise<number>,
	mutations: readonly MutationInput[],
	onProgress: (progress: ImportProgress) => void,
	signal?: AbortSignal,
	window = 40,
): Promise<ImportProgress> {
	const progress: ImportProgress = { done: 0, total: mutations.length, failed: [] };
	const waiting = new Set<Promise<void>>();
	for (const mutation of mutations) {
		if (signal?.aborted) break;
		const settled = mutate(mutation).then(
			() => {},
			(error: unknown) => {
				progress.failed.push({
					mutation,
					message: error instanceof Error ? error.message : String(error),
				});
			},
		);
		const tracked = settled.finally(() => {
			waiting.delete(tracked);
			progress.done++;
			onProgress({ ...progress, failed: [...progress.failed] });
		});
		waiting.add(tracked);
		if (waiting.size >= window) await Promise.race(waiting);
	}
	await Promise.all(waiting);
	return progress;
}

/** Run after the mutation acknowledgements, including when a previous import made all the issues. */
export async function restoreImportSources(
	plan: ImportPlan,
	result: ImportProgress,
	restore: (
		input: SourceRestore,
	) => Promise<{ ok: true; value: RestoreCounts } | { ok: false; message: string }>,
	signal?: AbortSignal,
) {
	if (
		signal?.aborted ||
		(!plan.sources.length && !plan.presentSources && !plan.missingTeams && !plan.largeSettings)
	)
		return;
	if (
		result.failed.some(
			({ mutation, message }) =>
				mutation.name === "issue.create" && message !== "Issue id already exists",
		)
	) {
		result.sourceResult =
			"Import again after the refused changes are resolved to restore sources and signals.";
		return;
	}
	const counts = {
		restored: 0,
		present: plan.presentSources,
		bound: 0,
		dropped: 0,
		outsideFile: 0,
		otherTeam: 0,
		alreadyLinked: 0,
		overLimit: 0,
		repeatedIssue: 0,
		invalid: 0,
	};
	let message = "";
	try {
		for (const { drops, ...input } of plan.sources) {
			if (signal?.aborted) break;
			const answer = await restore(input);
			if (!answer.ok) {
				message = answer.message;
				break;
			}
			counts.restored += answer.value.restored;
			counts.present += answer.value.present;
			counts.overLimit += answer.value.overLimit;
			counts.bound += answer.value.bound;
			counts.dropped += answer.value.dropped;
			counts.otherTeam += answer.value.otherTeam;
			counts.alreadyLinked += answer.value.alreadyLinked;
			if (answer.value.restored) {
				counts.repeatedIssue += drops.repeatedIssue;
				counts.invalid += drops.invalid;
				counts.outsideFile += drops.outsideFile;
				counts.otherTeam += drops.otherTeam;
				counts.alreadyLinked += drops.alreadyLinked;
				counts.overLimit += drops.overLimit;
				counts.dropped +=
					drops.repeatedIssue +
					drops.invalid +
					drops.outsideFile +
					drops.otherTeam +
					drops.alreadyLinked +
					drops.overLimit;
			}
		}
	} catch {
		message = "Could not finish restoring sources. Import the same file again.";
	}
	result.sourceResult = [
		`${counts.restored} ${counts.restored === 1 ? "source" : "sources"} restored, ${counts.present} already present, ${counts.bound} ${counts.bound === 1 ? "signal" : "signals"} bound, ${counts.dropped} dropped.`,
		counts.outsideFile &&
			`${counts.outsideFile} ${counts.outsideFile === 1 ? "issue" : "issues"} not in the file.`,
		counts.otherTeam &&
			`${counts.otherTeam} ${counts.otherTeam === 1 ? "issue" : "issues"} in another team.`,
		counts.alreadyLinked &&
			`${counts.alreadyLinked} ${counts.alreadyLinked === 1 ? "issue" : "issues"} already linked.`,
		counts.overLimit && `${counts.overLimit} over the limit.`,
		counts.repeatedIssue && `${counts.repeatedIssue} dropped (issue id repeated in the file).`,
		counts.invalid && `${counts.invalid} invalid signal${counts.invalid === 1 ? "" : "s"}.`,
		plan.largeSettings && `${plan.largeSettings} skipped (settings too large).`,
		plan.missingTeams &&
			`${plan.missingTeams} ${plan.missingTeams === 1 ? "source" : "sources"} skipped (team missing).`,
		message,
	]
		.filter(Boolean)
		.join(" ");
}
