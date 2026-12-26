// @vitest-environment happy-dom
import { type Activity, type Issue, MAX_BATCH_UNDO_ACTIVITIES } from "@gateweave/track-protocol";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceProvider } from "#/components/workspace/context";
import { CommentEditDescription, IssueActivity } from "./issue-activity";

let activities: Activity[] = [];
const mutate = vi.hoisted(() => vi.fn());

vi.mock("@gateweave/track-sync-client/react", () => ({
	useSyncClient: () => ({ getPending: () => [], mutate }),
	useSyncStatus: () => undefined,
}));

vi.mock("#/lib/queries", () => {
	const noRows = new Map();
	return {
		useIssueActivity: () => activities,
		useIssueComments: () => [],
		useActiveMembers: () => [],
		useStatuses: () => [],
		useMembersById: () => noRows,
		useRulesById: () => noRows,
		useLabelsById: () => noRows,
		useProjectsById: () => noRows,
		useIssuesById: () => noRows,
		useTeamsById: () => noRows,
		useCyclesById: () => noRows,
	};
});

afterEach(() => {
	cleanup();
	activities = [];
	mutate.mockReset();
	vi.useRealTimers();
});

function activityPage(issue: Issue) {
	return (
		<WorkspaceProvider
			workspace={{
				id: "ws",
				slug: "ws",
				name: "Workspace",
				userId: "owner",
				role: "owner",
				demo: true,
			}}
		>
			<IssueActivity issue={issue} />
		</WorkspaceProvider>
	);
}

function renderActivity(issue: Issue) {
	return render(activityPage(issue));
}

it("renders the first previous text and its truncation mark in comment history", () => {
	const html = renderToStaticMarkup(
		<CommentEditDescription from="Original text\n\n[… truncated]" />,
	);
	expect(html).toContain("edited a comment");
	expect(html).toContain("Original text");
	expect(html).toContain("[… truncated]");
});

it("shows the previous text from a button, not only on hover", () => {
	const page = render(<CommentEditDescription from="Original text" />);
	const button = page.getByRole("button", { name: "Show the previous text" });
	expect(button.getAttribute("aria-expanded")).toBe("false");
	const previous = page.getByText("Original text");
	expect(previous.hidden).toBe(true);
	expect(button.getAttribute("aria-controls")).toBe(previous.id);
	fireEvent.click(button);
	expect(
		page.getByRole("button", { name: "Hide the previous text" }).getAttribute("aria-expanded"),
	).toBe("true");
	expect(previous.hidden).toBe(false);
	expect(previous.closest("[title]")).toBeNull();
});

it("updates the selection at its own deadline and closes an outdated confirmation", () => {
	vi.useFakeTimers();
	const now = Date.now();
	const issue = {
		id: "issue-1",
		teamId: "team-1",
		creatorId: "owner",
		createdAt: now,
		archivedAt: null,
		undoFieldVersions: { priority: 3 },
	} as Issue;
	for (const [index, delay] of [1_000, 2_000, 2_000].entries()) {
		activities.push({
			id: `edit-${index}`,
			issueId: issue.id,
			actorId: "triage",
			change: { type: "priority", from: 3, to: 1 },
			proposedBy: null,
			source: null,
			undoUntil: now + delay,
			undoVersion: index + 1,
			createdAt: now,
			updatedAt: now,
		});
	}
	const page = renderActivity(issue);
	fireEvent.click(page.getByRole("button", { name: "Select agent edits" }));
	for (const edit of page.getAllByRole("checkbox", { name: "Select priority edit" })) {
		fireEvent.click(edit);
	}
	fireEvent.click(page.getByRole("button", { name: "Undo selected" }));
	expect(page.getByRole("dialog", { name: "Undo 3 agent edits?" })).toBeTruthy();

	act(() => {
		vi.advanceTimersByTime(1_000);
	});

	expect(page.queryByRole("dialog")).toBeNull();
	expect(page.getAllByRole("checkbox", { name: "Select priority edit" })).toHaveLength(2);
	expect(page.getByText("Undo expired")).toBeTruthy();
});

it("renders title selection, plain confirmation text and per-field batch results in Activity", () => {
	const now = Date.now();
	const issue = {
		id: "issue-1",
		teamId: "team-1",
		creatorId: "owner",
		createdAt: now,
		archivedAt: null,
		undoFieldVersions: { title: 2, priority: 3 },
	} as Issue;
	const entry = {
		issueId: issue.id,
		actorId: "triage",
		proposedBy: null,
		source: null,
		createdAt: now,
		updatedAt: now,
	};
	activities.push(
		{
			...entry,
			id: "title",
			change: { type: "title", from: "<draft> & notes", to: "Ready for review" },
			undoUntil: now + 60_000,
			undoVersion: 2,
		},
		{
			...entry,
			id: "priority",
			change: { type: "priority", from: 3, to: 1 },
			undoUntil: now + 60_000,
			undoVersion: 3,
		},
		{
			...entry,
			id: "summary",
			actorId: "owner",
			change: {
				type: "undoBatch",
				activityIds: ["older-title"],
				fields: { title: "restored", priority: "stale" },
			},
		},
	);
	const page = renderActivity(issue);
	fireEvent.click(page.getByRole("button", { name: "Undo title change" }));
	const dialog = within(page.getByRole("dialog", { name: "Revert title?" }));
	expect(dialog.getByText("Restore the title to “<draft> & notes”.")).toBeTruthy();
	fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	fireEvent.click(page.getByRole("button", { name: "Select agent edits" }));
	expect(page.getByRole("checkbox", { name: "Select title edit" })).toBeTruthy();
	expect(
		page.getByText("undid selected agent edits (title restored, priority changed or has a gap)", {
			exact: false,
		}),
	).toBeTruthy();
	expect(page.getByRole("link", { name: "Original edit 1" }).getAttribute("href")).toBe(
		"#activity-older-title",
	);
});

it("selects only the bounded run and asks again when a new edit arrives", () => {
	const now = Date.now();
	const issue = {
		id: "issue-1",
		teamId: "team-1",
		creatorId: "owner",
		createdAt: now,
		archivedAt: null,
	} as Issue;
	function edit(id: string, undoGroup: string): Activity {
		return {
			id,
			undoGroup,
			issueId: issue.id,
			actorId: "triage",
			change: { type: "priority", from: 3, to: 1 },
			proposedBy: null,
			source: null,
			undoUntil: now + 60_000,
			createdAt: now,
			updatedAt: now,
		};
	}
	activities = [
		edit("a1", "run-a"),
		edit("b1", "run-b"),
		edit("a2", "run-a"),
		edit("b2", "run-b"),
		...Array.from({ length: MAX_BATCH_UNDO_ACTIVITIES + 1 }, (_, index) =>
			edit(`large-${index}`, "large-run"),
		),
	];
	const page = renderActivity(issue);
	const selectRun = page.getAllByRole("button", { name: "Select edits from this run" });
	expect(selectRun).toHaveLength(2);
	const [first] = selectRun;
	if (!first) throw new Error("Missing first run");
	fireEvent.click(first);
	fireEvent.click(page.getByRole("button", { name: "Undo selected" }));
	expect(page.getByRole("dialog", { name: "Undo 2 agent edits?" })).toBeTruthy();

	activities = [...activities, edit("a3", "run-a")];
	page.rerender(activityPage(issue));
	expect(page.queryByRole("dialog")).toBeNull();
	expect(mutate).not.toHaveBeenCalled();

	fireEvent.click(page.getByRole("button", { name: "Undo selected" }));
	const dialog = within(page.getByRole("dialog", { name: "Undo 3 agent edits?" }));
	fireEvent.click(dialog.getByRole("button", { name: "Undo selected" }));
	expect(mutate).toHaveBeenCalledExactlyOnceWith({
		name: "activity.undoBatch",
		args: { issueId: issue.id, activityIds: ["a1", "a2", "a3"] },
	});
});
