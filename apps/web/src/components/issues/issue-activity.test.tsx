// @vitest-environment happy-dom
import type { Activity, Issue } from "@gateweave/track-protocol";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceProvider } from "#/components/workspace/context";
import { CommentEditDescription, IssueActivity } from "./issue-activity";

const activities: Activity[] = [];

vi.mock("@gateweave/track-sync-client/react", () => ({
	useSyncClient: () => ({ getPending: () => [] }),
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
	activities.length = 0;
	vi.useRealTimers();
});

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
	const page = render(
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
		</WorkspaceProvider>,
	);
	fireEvent.click(page.getByRole("button", { name: "Select agent edits" }));
	for (const edit of page.getAllByRole("checkbox", { name: "Select priority edit" })) {
		fireEvent.click(edit);
	}
	fireEvent.click(page.getByRole("button", { name: "Undo selected" }));
	expect(page.getByRole("dialog", { name: "Undo 3 agent edits?" })).toBeTruthy();

	act(() => vi.advanceTimersByTime(1_000));

	expect(page.queryByRole("dialog")).toBeNull();
	expect(page.getAllByRole("checkbox", { name: "Select priority edit" })).toHaveLength(2);
	expect(page.getByText("Undo expired")).toBeTruthy();
});
