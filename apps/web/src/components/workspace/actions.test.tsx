// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceActionsProvider } from "./actions";
import { type IssueDefaults, useWorkspaceActions } from "./context";

// What is pressed before the workspace has loaded, when it looks as if it had no teams.

const now = vi.hoisted(() => ({
	loaded: false,
	teams: [] as { id: string; key: string }[],
	role: "admin",
}));
const toast = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@tanstack/react-router", () => ({ useParams: () => ({ teamKey: "ENG" }) }));
vi.mock("@gateweave/track-sync-client/react", () => ({
	useSyncStatus: () => ({ connection: "connecting", loaded: now.loaded, pending: 0 }),
}));
vi.mock("#/lib/queries", () => ({
	useMembersById: () => new Map(),
	useProject: () => undefined,
	useTeams: () => now.teams,
	useTeamByKey: (key: string) => now.teams.find((team) => team.key === key),
}));
vi.mock("./context", async (original) => ({
	...(await original<typeof import("./context")>()),
	useMyRole: () => now.role,
}));
vi.mock("#/components/issues/create-issue-dialog", () => ({
	CreateIssueDialog: ({ defaults }: { defaults: IssueDefaults }) => (
		<div role="dialog">New issue {JSON.stringify(defaults)}</div>
	),
}));
vi.mock("#/components/teams/create-team-dialog", () => ({
	CreateTeamDialog: () => <div role="dialog">New team</div>,
}));
vi.mock("#/components/projects/create-project-dialog", () => ({ CreateProjectDialog: () => null }));
vi.mock("./command-palette", () => ({
	CommandPalette: () => <div role="dialog">Palette</div>,
}));
vi.mock("./shortcuts-dialog", () => ({ ShortcutsDialog: () => null }));

/** A page of issues, which is on screen only once the workspace has loaded. */
function IssuesPage() {
	const { setPageDefaults } = useWorkspaceActions();
	useEffect(() => {
		setPageDefaults({ priority: 1 });
		return () => setPageDefaults(null);
	}, [setPageDefaults]);
	return null;
}

function Shell() {
	const actions = useWorkspaceActions();
	return (
		<>
			<button type="button" onClick={() => actions.createIssue({ status: "todo" })}>
				{actions.issueWaiting ? "Waiting" : "Create"}
			</button>
			{now.loaded && <IssuesPage />}
		</>
	);
}
const app = () => (
	<WorkspaceActionsProvider>
		<Shell />
	</WorkspaceActionsProvider>
);

beforeEach(() => Object.assign(now, { loaded: false, teams: [], role: "admin" }));
afterEach(() => {
	cleanup();
	toast.info.mockClear();
});

const ENG = { id: "team-1", key: "ENG" };
const dialog = () => screen.queryByRole("dialog")?.textContent ?? null;

it("opens the new issue once the workspace has loaded, with what the page asks for", () => {
	const page = render(app());
	fireEvent.click(screen.getByRole("button", { name: "Create" }));
	expect(dialog()).toBeNull();
	expect(screen.getByRole("button", { name: "Waiting" })).toBeTruthy();

	Object.assign(now, { loaded: true, teams: [ENG] });
	page.rerender(app());
	expect(dialog()).toBe('New issue {"teamId":"team-1","status":"todo","priority":1}');
	expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();
});

it("keeps the shortcut's press too", () => {
	const page = render(app());
	fireEvent.keyDown(document.body, { key: "c" });
	expect(dialog()).toBeNull();

	Object.assign(now, { loaded: true, teams: [ENG] });
	page.rerender(app());
	expect(dialog()).toContain("New issue");
});

it("offers the first team when the loaded workspace has none", () => {
	const page = render(app());
	fireEvent.click(screen.getByRole("button", { name: "Create" }));
	now.loaded = true;
	page.rerender(app());
	expect(dialog()).toBe("New team");
});

it("tells a member once that there is no team, and only when that is known", () => {
	now.role = "member";
	const page = render(app());
	fireEvent.click(screen.getByRole("button", { name: "Create" }));
	expect(toast.info).not.toHaveBeenCalled();
	now.loaded = true;
	page.rerender(app());
	page.rerender(app());
	expect(toast.info).toHaveBeenCalledOnce();
	expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();
});

it("lets what was asked for last win", () => {
	const page = render(app());
	fireEvent.click(screen.getByRole("button", { name: "Create" }));
	act(() => void fireEvent.keyDown(document.body, { key: "k", ctrlKey: true }));
	expect(dialog()).toBe("Palette");

	Object.assign(now, { loaded: true, teams: [ENG] });
	page.rerender(app());
	expect(dialog()).toBe("Palette");
});
