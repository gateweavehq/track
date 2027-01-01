import type { Project } from "@gateweave/track-protocol";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { Breakdown, InsightsPage } from "#/components/insights/insights-page";
import { useWorkspace } from "#/components/workspace/context";
import { localZone } from "#/lib/cycles";
import {
	type InsightSearch,
	matchesInsightSearch,
	projectInsights,
	sharedZone,
} from "#/lib/insights";
import {
	useActiveIssuesById,
	useActivitiesById,
	useIssuesById,
	useStatuses,
	useTeamsById,
} from "#/lib/queries";

/**
 * A project's insights, across the teams its issues are in. A project has no time zone of its
 * own: its weeks are counted in its teams' zone where they share one, else in the viewer's.
 */
export function ProjectInsights({
	project,
	search,
	onSearchChange,
}: {
	project: Project;
	search: InsightSearch;
	onSearchChange: (patch: Partial<InsightSearch>) => void;
}) {
	const { slug } = useWorkspace();
	// Archived issues' history and labels stay on the server, so insights read the others.
	const issues = useActiveIssuesById();
	// The zone goes by archived ones too, as in the MCP tool `get_insights`, so the weeks agree.
	const everyIssue = useIssuesById();
	const activities = useActivitiesById();
	const statuses = useStatuses();
	const teams = useTeamsById();
	const insights = useMemo(() => {
		const inProject = [...everyIssue.values()].filter((issue) => issue.projectId === project.id);
		return projectInsights({
			projectId: project.id,
			issues: [...issues.values()].filter((issue) => matchesInsightSearch(issue, search)),
			activities: activities.values(),
			statuses,
			timeZone: sharedZone(inProject, teams) ?? localZone(),
			now: Date.now(),
			weeks: search.weeks ?? 12,
		});
	}, [project.id, issues, everyIssue, activities, statuses, teams, search]);

	return (
		<InsightsPage
			trail={
				<Link
					to="/$workspace/project/$projectId"
					params={{ workspace: slug, projectId: project.id }}
					className="truncate text-sm text-muted-foreground hover:text-foreground"
				>
					{project.name}
				</Link>
			}
			insights={insights}
			search={search}
			onSearchChange={onSearchChange}
			breakdown={
				<Breakdown
					title="Open by team"
					rows={insights.byTeam}
					rowKey={(id) => id}
					label={(id) => {
						const team = teams.get(id);
						return (
							<>
								<span className="w-9 shrink-0 font-mono text-xs text-muted-foreground">
									{team?.key ?? ""}
								</span>
								<span className="truncate">{team?.name ?? "Deleted team"}</span>
							</>
						);
					}}
				/>
			}
		/>
	);
}
