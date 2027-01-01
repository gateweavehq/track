// @vitest-environment happy-dom
import type { Project } from "@gateweave/track-protocol";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const active = { id: "i1", teamId: "a", projectId: "p", archivedAt: null, intake: false };
const archived = { id: "i2", teamId: "c", projectId: "p", archivedAt: 1 };
const none = new Map();
const activeIssues = new Map([["i1", active]]);
const teams = new Map([
	["a", { cycles: null, timeZone: "Pacific/Auckland" }],
	["c", { cycles: null, timeZone: "America/Los_Angeles" }],
]);
let everyIssue = new Map<string, object>(activeIssues);
const projectInsights = vi.hoisted(() =>
	vi.fn((_: { timeZone: string; issues: unknown[] }) => ({ byTeam: [] })),
);

vi.mock("#/lib/queries", () => ({
	useActiveIssuesById: () => activeIssues,
	useIssuesById: () => everyIssue,
	useActivitiesById: () => none,
	useStatuses: () => none,
	useTeamsById: () => teams,
}));
vi.mock("#/lib/insights", async (original) => ({
	...(await original<typeof import("#/lib/insights")>()),
	projectInsights,
}));
vi.mock("#/lib/cycles", () => ({ localZone: () => "Europe/Berlin" }));
vi.mock("#/components/insights/insights-page", () => ({
	InsightsPage: () => null,
	Breakdown: () => null,
}));
vi.mock("#/components/workspace/context", () => ({ useWorkspace: () => ({ slug: "ws" }) }));
vi.mock("@tanstack/react-router", () => ({ Link: () => null }));

const { ProjectInsights } = await import("./project-insights");

afterEach(cleanup);

it("picks the zone from archived issues too, and counts only the others", () => {
	const search = {};
	const view = () => (
		<ProjectInsights project={{ id: "p" } as Project} search={search} onSearchChange={vi.fn()} />
	);
	const page = render(view());
	expect(projectInsights.mock.lastCall?.[0].timeZone).toBe("Pacific/Auckland");
	// An archived issue of a team elsewhere arrives: the teams no longer share a zone.
	everyIssue = new Map<string, object>([...activeIssues, ["i2", archived]]);
	page.rerender(view());
	expect(projectInsights.mock.lastCall?.[0].timeZone).toBe("Europe/Berlin");
	expect(projectInsights.mock.lastCall?.[0].issues).toEqual([active]);
});
