import type { Issue, MutationInput } from "@gateweave/track-protocol";
import type { MutateResult, PanelView, WebhookResult } from "@gateweave/track-sync-server";
import type { RoutedComment, WorkspaceAccess } from "./tools";

// What a key limited to teams reaches. This is the one place that decides it: the tools only see
// a workspace through `WorkspaceAccess`, so a tool cannot read or write past what is here.
// Something of another team answers exactly as something that does not exist.

/** What the limit has to ask the workspace beyond what the tools do. */
export interface TeamFacts {
	/** The teams that have a live issue in each project. */
	projectTeams(): Promise<Map<string, string[]>>;
	/** The team of the issue a comment is on. */
	commentTeam(commentId: string): Promise<string | undefined>;
}

/** Every member, optional ones too, so a new way into the workspace does not compile unanswered. */
type Every<T> = { [Key in keyof Required<T>]: T[Key] };

const refused = (message: string): MutateResult => ({ ok: false, reason: "forbidden", message });
const missing = (message: string): MutateResult => ({ ok: false, reason: "not_found", message });
const NO_PANEL = { ok: false, reason: "not_found", message: "Panel not found" } as const;

export function limitToTeams(
	workspace: WorkspaceAccess,
	teamIds: readonly string[],
	facts: TeamFacts,
): WorkspaceAccess {
	const allowed = new Set(teamIds);
	// What this request has been shown, which is all it may then change by id.
	const seenRelations = new Set<string>();
	const seenComments = new Set<string>();

	const own = <T extends Pick<Issue, "teamId">>(issue: T | null): T | null =>
		issue && allowed.has(issue.teamId) ? issue : null;
	const issue = async (id: string) => own(await workspace.issue(id));
	const has = async (id: string) => (await issue(id)) !== null;

	/**
	 * A project is the key's while it has issues and every one is in the key's teams. Its name,
	 * description, health and updates speak of all its issues, and an empty one is nobody's yet.
	 */
	const projects = async () =>
		new Set(
			[...(await facts.projectTeams())]
				.filter(([, teams]) => teams.every((team) => allowed.has(team)))
				.map(([id]) => id),
		);

	/** The query held to the key's teams, whatever else it asks for. */
	const held = async <T extends { projectId?: string | undefined }>(query: T) => ({
		...query,
		teamIds,
		// A project the key does not see matches nothing, as a project that does not exist.
		...(query.projectId !== undefined &&
			!(await projects()).has(query.projectId) && { teamIds: [] }),
	});

	const visibleComment = async (id: string) => {
		const team = await facts.commentTeam(id);
		return team !== undefined && allowed.has(team);
	};

	/** A routing names other comments by id. One on another team's issue is left out. */
	const routed = async (each: RoutedComment): Promise<RoutedComment> => {
		if (!each.routing) return each;
		const routing = { ...each.routing };
		for (const field of ["ack_of", "supersedes", "rejected_ack_of"] as const) {
			const id = routing[field];
			if (id !== undefined && !(await visibleComment(id))) delete routing[field];
		}
		return { ...each, routing };
	};

	/** A closing answer on another team's issue is left out: the request only says it closed. */
	const comment = async (given: RoutedComment): Promise<RoutedComment> => {
		const each = await routed(given);
		const closer = each.decision?.closedBy;
		if (!each.decision || !closer) return each;
		if (await visibleComment(closer.id)) return each;
		const { closedBy: _, ...decision } = each.decision;
		return { ...each, decision };
	};

	const panel = (result: WebhookResult<PanelView>): WebhookResult<PanelView> =>
		result.ok && !allowed.has(result.value.issueRef.teamId) ? NO_PANEL : result;

	async function mutate(mutation: MutationInput): Promise<MutateResult> {
		switch (mutation.name) {
			case "issue.create": {
				const { teamId, parentId, projectId } = mutation.args;
				if (!allowed.has(teamId)) return missing("Team not found");
				if (parentId && !(await has(parentId))) return missing("Issue not found");
				if (projectId && !(await projects()).has(projectId)) return missing("Project not found");
				break;
			}
			case "issue.update": {
				const { id, patch } = mutation.args;
				if (!(await has(id))) return missing("Issue not found");
				if ("teamId" in patch) return refused("This key cannot move an issue between teams");
				if (patch.parentId && !(await has(patch.parentId))) return missing("Issue not found");
				if (patch.projectId && !(await projects()).has(patch.projectId)) {
					return missing("Project not found");
				}
				break;
			}
			case "issue.addLabel":
			case "issue.removeLabel":
			case "issue.archive":
			case "issue.accept":
			case "issue.decline":
				if (!(await has(mutation.args.id))) return missing("Issue not found");
				break;
			case "relation.create": {
				const { issueId, relatedIssueId } = mutation.args;
				if (!(await has(issueId)) || !(await has(relatedIssueId))) {
					return missing("Issue not found");
				}
				break;
			}
			case "relation.delete":
				if (!seenRelations.has(mutation.args.id)) return missing("Relation not found");
				break;
			case "comment.create": {
				const { issueId, routing } = mutation.args;
				if (!(await has(issueId))) return missing("Issue not found");
				// Answering or replacing a request changes it, so it must be the key's too.
				const target = routing?.ack_of ?? routing?.supersedes;
				if (target) {
					const team = await facts.commentTeam(target);
					if (team === undefined || !allowed.has(team)) {
						return {
							ok: false,
							reason: "invalid",
							message: "An open request in this workspace is required",
						};
					}
				}
				break;
			}
			case "comment.update":
				if (!seenComments.has(mutation.args.id)) return missing("Comment not found");
				break;
			case "projectUpdate.create":
				if (!(await projects()).has(mutation.args.projectId)) return missing("Project not found");
				break;
			// Labels, teams and projects are the whole workspace's, and so is anything added later.
			default:
				return refused("A key limited to teams cannot do this");
		}
		return workspace.mutate(mutation);
	}

	const limited: Every<WorkspaceAccess> = {
		slug: workspace.slug,
		me: workspace.me,
		async directory() {
			const directory = await workspace.directory();
			const visible = await projects();
			const of = <T extends { teamId: string }>(rows: T[]) =>
				rows.filter((row) => allowed.has(row.teamId));
			return {
				teams: directory.teams.filter((team) => allowed.has(team.id)),
				statuses: of(directory.statuses),
				cycles: of(directory.cycles),
				templates: of(directory.templates),
				// Labels and members belong to the workspace, not to a team.
				labels: directory.labels,
				members: directory.members,
				projects: directory.projects.filter((project) => visible.has(project.id)),
				projectHealth: Object.fromEntries(
					Object.entries(directory.projectHealth).filter(([id]) => visible.has(id)),
				),
			};
		},
		async openPanel(input) {
			if (!(await has(input.issueId))) {
				return { ok: false, reason: "not_found", message: "Issue not found" };
			}
			return workspace.openPanel(input);
		},
		async submitPosition(input) {
			const before = panel(await workspace.getPanel({ panelId: input.panelId }));
			return before.ok ? panel(await workspace.submitPosition(input)) : before;
		},
		getPanel: async (input) => panel(await workspace.getPanel(input)),
		issues: async (query) => workspace.issues(await held(query)),
		issuePage: async (query, version) => workspace.issuePage(await held(query), version),
		// The workspace filters these two itself, before it cuts the page.
		waiting: workspace.waiting,
		changes: workspace.changes,
		issue,
		issueByKey: async (teamKey, number) => own(await workspace.issueByKey(teamKey, number)),
		async comments(issueId) {
			if (!(await has(issueId))) return [];
			const comments = await workspace.comments(issueId);
			for (const each of comments) seenComments.add(each.id);
			return Promise.all(comments.map(comment));
		},
		async projectUpdates(projectId) {
			if (!(await projects()).has(projectId)) return [];
			const updates = await workspace.projectUpdates(projectId);
			// Asked again: another team's issue may have joined the project during the read.
			return (await projects()).has(projectId) ? updates : [];
		},
		async insightSource(scope) {
			const visible =
				"teamId" in scope ? allowed.has(scope.teamId) : (await projects()).has(scope.projectId);
			if (!visible) return { issues: [], activities: [] };
			const source = await workspace.insightSource(scope);
			const issues = source.issues.filter((each) => allowed.has(each.teamId));
			const ids = new Set(issues.map((each) => each.id));
			return { issues, activities: source.activities.filter((each) => ids.has(each.issueId)) };
		},
		async proposals(issueId) {
			if (!(await has(issueId))) return [];
			const visible = await projects();
			return (await workspace.proposals(issueId)).filter(
				({ change }) => change.type !== "project" || change.to === null || visible.has(change.to),
			);
		},
		async relations(issueId) {
			if (!(await has(issueId))) return [];
			const relations = [];
			for (const relation of await workspace.relations(issueId)) {
				const other = relation.issueId === issueId ? relation.relatedIssueId : relation.issueId;
				if (!(await has(other))) continue;
				seenRelations.add(relation.id);
				relations.push(relation);
			}
			return relations;
		},
		async pullRequests(issueId) {
			return (await has(issueId)) ? workspace.pullRequests(issueId) : [];
		},
		// A position in the manual order, never shown to anyone.
		lastSortOrder: workspace.lastSortOrder,
		async readAttachment(issueId, path, preview) {
			if (!workspace.readAttachment || !(await has(issueId))) return { refused: "not_found" };
			return workspace.readAttachment(issueId, path, preview);
		},
		// An upload stores a file that no team has until a description or a comment names it.
		uploadAddress: workspace.uploadAddress,
		mutate,
		agentReportTeam:
			workspace.agentReportTeam &&
			(async () => {
				const team = (await workspace.agentReportTeam?.()) ?? null;
				return team !== null && allowed.has(team) ? team : null;
			}),
		fileReport:
			workspace.fileReport &&
			(async (mutation) => {
				if (mutation.name !== "issue.create" || !allowed.has(mutation.args.teamId)) {
					return { ok: false, reason: "not_found", message: "Team not found" };
				}
				return workspace.fileReport?.(mutation) as ReturnType<
					NonNullable<WorkspaceAccess["fileReport"]>
				>;
			}),
	};
	return limited;
}
