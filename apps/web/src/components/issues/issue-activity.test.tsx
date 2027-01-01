// @vitest-environment happy-dom
import {
	type Activity,
	CHANGE_FAILED_MESSAGE,
	type Comment,
	type Issue,
	MAX_BATCH_UNDO_ACTIVITIES,
	type Member,
} from "@gateweave/track-protocol";
import { MutationError } from "@gateweave/track-sync-client";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceProvider } from "#/components/workspace/context";
import { forgetDrafts, keepRefusedComment, writeDraft } from "#/lib/drafts";
import { CommentEditDescription, IssueActivity } from "./issue-activity";

let activities: Activity[] = [];
let comments: Comment[] = [];
let members = new Map<string, Member>();
const mutate = vi.hoisted(() => vi.fn());

vi.mock("@gateweave/track-sync-client/react", () => ({
	useSyncClient: () => ({ getPending: () => [], mutate }),
	useSyncStatus: () => undefined,
}));

vi.mock("#/lib/queries", () => {
	const noRows = new Map();
	return {
		useIssueActivity: () => activities,
		useIssueComments: () => comments,
		useActiveMembers: () => [],
		useStatuses: () => [],
		useMembersById: () => members,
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
	comments = [];
	members = new Map();
	window.location.hash = "";
	mutate.mockReset();
	sessionStorage.clear();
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

describe("the agent log", () => {
	const issue = {
		id: "issue-1",
		teamId: "team-1",
		creatorId: "owner",
		createdAt: 1_000,
		archivedAt: null,
		undoFieldVersions: {},
	} as unknown as Issue;
	const member = (id: string, name: string, role: Member["role"]): Member => ({
		id,
		name,
		email: `${id}@example.com`,
		image: null,
		role,
		proposes: [],
		removedAt: null,
	});
	const comment = (id: string, authorId: string, body: string, at: number): Comment => ({
		id,
		issueId: issue.id,
		authorId,
		body,
		createdAt: at,
		updatedAt: at,
	});
	function seed() {
		members = new Map([
			["owner", member("owner", "Owner", "owner")],
			["bot", member("bot", "Bot", "agent")],
		]);
		comments = [
			comment("person", "owner", "Please look at the login page.", 2_000),
			comment("agent", "bot", "Took the task.", 3_000),
			comment("seat", "owner", "[Codex → Product] status · TRK-1 · tests pass · reply: no", 4_000),
			comment(
				"ask",
				"owner",
				"[Product → Owner] question · TRK-1 · which colour? · reply: yes",
				5_000,
			),
		];
	}
	const shown = (page: ReturnType<typeof renderActivity>) =>
		page.getAllByRole("article").map((article) => article.getAttribute("aria-label"));

	it("shows people's comments and questions, and keeps the agents' talk closed", () => {
		seed();
		const page = renderActivity(issue);
		const toggle = page.getByRole("button", { name: "Agent log (2)" });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(page.getByText("Please look at the login page.")).toBeTruthy();
		expect(page.getByText(/which colour\?/)).toBeTruthy();
		expect(page.queryByText("Took the task.")).toBeNull();
		expect(page.queryByText(/tests pass/)).toBeNull();
		expect(shown(page)).toHaveLength(2);

		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(page.getByText("Took the task.")).toBeTruthy();
		expect(page.getByText(/tests pass/)).toBeTruthy();
		expect(shown(page)).toHaveLength(4);
	});

	it("opens by itself when a link points to a comment inside it", () => {
		seed();
		window.location.hash = "#comment-seat";
		const page = renderActivity(issue);
		expect(page.getByRole("button", { name: "Agent log (2)" }).getAttribute("aria-expanded")).toBe(
			"true",
		);
		expect(page.container.querySelector("#comment-seat")?.textContent).toContain("tests pass");
	});

	it("follows a link once, so closing the log holds while comments sync", () => {
		seed();
		window.location.hash = "#comment-seat";
		const page = renderActivity(issue);
		const toggle = () => page.getByRole("button", { name: /Agent log/ });
		expect(toggle().getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(toggle());
		expect(toggle().getAttribute("aria-expanded")).toBe("false");
		comments = [...comments, comment("later", "owner", "One more thing.", 6_000)];
		page.rerender(activityPage(issue));
		expect(page.getByText("One more thing.")).toBeTruthy();
		expect(toggle().getAttribute("aria-expanded")).toBe("false");
	});

	it("follows the same link again after going to another address", () => {
		seed();
		window.location.hash = "#comment-seat";
		const page = renderActivity(issue);
		const toggle = () => page.getByRole("button", { name: /Agent log/ });
		expect(toggle().getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(toggle());
		expect(toggle().getAttribute("aria-expanded")).toBe("false");
		act(() => {
			window.location.hash = "#comment-person";
			window.dispatchEvent(new HashChangeEvent("hashchange"));
		});
		expect(toggle().getAttribute("aria-expanded")).toBe("false");
		act(() => {
			window.location.hash = "#comment-seat";
			window.dispatchEvent(new HashChangeEvent("hashchange"));
		});
		expect(toggle().getAttribute("aria-expanded")).toBe("true");
		expect(page.container.querySelector("#comment-seat")).toBeTruthy();
	});

	it("opens when the linked comment arrives with a later sync", () => {
		seed();
		const linked = comments.find((row) => row.id === "seat");
		comments = comments.filter((row) => row.id !== "seat");
		window.location.hash = "#comment-seat";
		const page = renderActivity(issue);
		expect(page.getByRole("button", { name: "Agent log (1)" }).getAttribute("aria-expanded")).toBe(
			"false",
		);
		if (linked) comments = [...comments, linked];
		page.rerender(activityPage(issue));
		expect(page.getByRole("button", { name: "Agent log (2)" }).getAttribute("aria-expanded")).toBe(
			"true",
		);
	});

	it("ignores a malformed link", () => {
		seed();
		window.location.hash = "#comment-%E0%A4%A";
		const page = renderActivity(issue);
		expect(page.getByRole("button", { name: "Agent log (2)" }).getAttribute("aria-expanded")).toBe(
			"false",
		);
	});

	it("puts a request between agents in the log, and keeps one for a person in sight", () => {
		seed();
		comments = [
			...comments,
			comment(
				"between",
				"owner",
				"[Product → Claude Orchestrator Local] review-request · TRK-1 · x\nwaiting on: Claude Orchestrator Local",
				7_000,
			),
		];
		const page = renderActivity(issue);
		// "ask" is addressed to Owner, a person of the workspace; "between" names no person.
		expect(page.getByText(/which colour\?/)).toBeTruthy();
		expect(page.getByRole("button", { name: "Agent log (3)" })).toBeTruthy();
	});

	/** Opens the edit box of the owner's comment `id` and types `text` into it. */
	function editTo(page: ReturnType<typeof renderActivity>, id: string, text: string) {
		const row = page.container.querySelector(`#comment-${id}`) as HTMLElement;
		const more = within(row).getByRole("button", { name: /More for the comment/ });
		fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
		fireEvent.click(page.getByRole("menuitem", { name: "Edit" }));
		fireEvent.change(page.getByRole("textbox", { name: "Edit comment" }), {
			target: { value: text },
		});
	}

	it("keeps an unsaved edit when the log closes and opens again", () => {
		seed();
		const page = renderActivity(issue);
		const toggle = () => page.getByRole("button", { name: /Agent log/ });
		fireEvent.click(toggle());
		editTo(page, "seat", "[Codex → Product] status · rewritten, not saved");
		fireEvent.click(toggle());
		expect(page.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
		fireEvent.click(toggle());
		const box = page.getByRole("textbox", { name: "Edit comment" }) as HTMLTextAreaElement;
		expect(box.value).toBe("[Codex → Product] status · rewritten, not saved");
		expect(mutate).not.toHaveBeenCalled();
	});

	it("keeps an unsaved edit when the comment moves out of the log", () => {
		seed();
		comments = [
			...comments,
			comment("maya", "owner", "[Product → Maya] question · TRK-1 · which font?", 7_000),
		];
		const page = renderActivity(issue);
		// Maya is not in the directory yet, so nobody the question names is a person here.
		fireEvent.click(page.getByRole("button", { name: "Agent log (3)" }));
		editTo(page, "maya", "[Product → Maya] question · which font, serif or not?");
		members = new Map([...members, ["maya", member("maya", "Maya", "member")]]);
		page.rerender(activityPage(issue));
		expect(page.getByRole("button", { name: "Agent log (2)" })).toBeTruthy();
		const box = page.getByRole("textbox", { name: "Edit comment" }) as HTMLTextAreaElement;
		expect(box.value).toBe("[Product → Maya] question · which font, serif or not?");
	});

	it("scrolls to a linked comment once its row is on the page, closed log or open", () => {
		const scrolled: string[] = [];
		const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
			this: HTMLElement,
		) {
			scrolled.push(this.id);
		});
		try {
			seed();
			window.location.hash = "#comment-seat";
			const page = renderActivity(issue);
			expect(scrolled).toEqual(["comment-seat"]);
			act(() => {
				window.location.hash = "#comment-agent";
				window.dispatchEvent(new HashChangeEvent("hashchange"));
			});
			expect(page.getByRole("button", { name: /Agent log/ }).getAttribute("aria-expanded")).toBe(
				"true",
			);
			expect(scrolled).toEqual(["comment-seat", "comment-agent"]);
			// A sync that adds a comment scrolls nowhere: the link was followed.
			comments = [...comments, comment("later", "owner", "One more thing.", 6_000)];
			page.rerender(activityPage(issue));
			expect(scrolled).toEqual(["comment-seat", "comment-agent"]);
		} finally {
			spy.mockRestore();
		}
	});

	it("stays closed for a link to a comment in sight, and is absent without agent talk", () => {
		seed();
		window.location.hash = "#comment-person";
		const page = renderActivity(issue);
		expect(page.getByRole("button", { name: "Agent log (2)" }).getAttribute("aria-expanded")).toBe(
			"false",
		);
		expect(page.container.querySelector("#comment-person")).toBeTruthy();
		cleanup();
		comments = comments.filter((row) => row.id === "person");
		expect(renderActivity(issue).queryByRole("button", { name: /Agent log/ })).toBeNull();
	});
});

// A release can take the page away while someone types (a new protocol, a missing file).
describe("comment text that has not been sent", () => {
	const issue = {
		id: "issue-1",
		teamId: "team-1",
		creatorId: "owner",
		createdAt: 1,
		undoFieldVersions: {},
	} as unknown as Issue;
	const box = (page: ReturnType<typeof render>, name: string) =>
		page.getByRole("textbox", { name }) as HTMLTextAreaElement;

	it("is there again when the page is loaded again, until it is sent", () => {
		const first = renderActivity(issue);
		fireEvent.change(box(first, "Comment"), { target: { value: "Half a thought" } });
		cleanup();

		const second = renderActivity(issue);
		expect(box(second, "Comment").value).toBe("Half a thought");
		fireEvent.click(second.getByRole("button", { name: "Comment" }));
		expect(mutate).toHaveBeenCalledTimes(1);
		cleanup();

		expect(box(renderActivity(issue), "Comment").value).toBe("");
		expect(sessionStorage.length).toBe(0);
	});

	it("opens an unsaved edit again, and forgets it when cancelled", () => {
		comments = [
			{
				id: "c1",
				issueId: issue.id,
				authorId: "owner",
				body: "Old words",
				createdAt: 1,
				updatedAt: 1,
			} as unknown as Comment,
		];
		sessionStorage.setItem("track:draft:owner:edit:issue-1:c1", "New words");
		const page = renderActivity(issue);
		expect(box(page, "Edit comment").value).toBe("New words");
		fireEvent.click(page.getByRole("button", { name: "Cancel" }));
		expect(sessionStorage.length).toBe(0);
	});

	it("comes back to the box when a stored comment can no longer be sent", () => {
		const page = renderActivity(issue);
		fireEvent.change(box(page, "Comment"), { target: { value: "Typed since" } });
		const stored = { name: "comment.create", args: { issueId: issue.id, body: "Typed before" } };
		let refusal: MutationError | undefined;
		act(() => {
			refusal = keepRefusedComment(
				"owner",
				new MutationError("invalid", "cannot read", stored, true),
			);
		});
		expect(box(page, "Comment").value).toBe("Typed since\n\nTyped before");
		expect(refusal?.message).toContain("in the comment box");
	});

	it("comes back to the box when the server failed to save it every time, and only then", () => {
		const page = renderActivity(issue);
		const comment = { name: "comment.create", args: { issueId: issue.id, body: "Typed once" } };
		const forbidden = new MutationError("forbidden", "Not yours", comment);
		const failed = new MutationError("invalid", CHANGE_FAILED_MESSAGE, comment);
		let refusal: MutationError | undefined;
		act(() => {
			expect(keepRefusedComment("owner", forbidden)).toBe(forbidden);
			refusal = keepRefusedComment("owner", failed);
		});
		expect(box(page, "Comment").value).toBe("Typed once");
		expect(refusal?.message).toContain("in the comment box");
	});

	it("goes away at sign-out", () => {
		writeDraft("owner", "new:issue-1", "Mine");
		forgetDrafts();
		expect(box(renderActivity(issue), "Comment").value).toBe("");
	});
});
