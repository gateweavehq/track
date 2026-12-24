import type { Activity, Comment, PullRequest, SyncedIssue } from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import {
	FINISHED_WITHIN,
	finished,
	inProgress,
	needsYou,
	openPullRequests,
	QUIET_AFTER,
} from "./overview";

const NOW = 1_800_000_000_000;
const teams = new Map([["t", { key: "ENG" }]]);
const statuses = new Map();

const issue = (id: string, number: number, status: string, over: object = {}) =>
	({
		id,
		teamId: "t",
		number,
		title: `Issue ${number}`,
		status,
		assigneeId: null,
		updatedAt: NOW,
		archivedAt: null,
		intake: false,
		...over,
	}) as unknown as SyncedIssue;
const byId = <T extends { id: string }>(...rows: T[]) => new Map(rows.map((row) => [row.id, row]));
const comment = (id: string, issueId: string, createdAt = NOW) =>
	({ id, issueId, authorId: "a", body: "Yes or no?", createdAt, updatedAt: createdAt }) as Comment;

describe("needsYou", () => {
	const issues = byId(issue("i", 1, "todo"));

	it("keeps the server's order and marks what is overdue", () => {
		const { items, missing } = needsYou(
			[
				{ commentId: "late", key: "ENG-1", dueAt: new Date(NOW - 1).toISOString() },
				{ commentId: "open", key: "ENG-1", dueAt: null },
			],
			byId(comment("open", "i"), comment("late", "i")),
			issues,
			teams,
			NOW,
		);
		expect(items.map((item) => [item.commentId, item.key, item.overdue])).toEqual([
			["late", "ENG-1", true],
			["open", "ENG-1", false],
		]);
		expect(missing).toEqual([]);
	});

	it("names a request whose comment or issue is not in this copy instead of hiding it", () => {
		const { items, missing } = needsYou(
			[
				{ commentId: "nowhere", key: "ENG-8", dueAt: null },
				{ commentId: "orphan", key: "ENG-9", dueAt: null },
			],
			byId(comment("orphan", "gone")),
			issues,
			teams,
			NOW,
		);
		expect(items).toEqual([]);
		expect(missing.map((request) => request.key)).toEqual(["ENG-8", "ENG-9"]);
	});
});

describe("inProgress", () => {
	it("lists started issues by last activity, where a comment and an edit of one count", () => {
		const old = NOW - QUIET_AFTER;
		const rows = inProgress(
			byId(
				issue("quiet", 1, "in_progress", { updatedAt: old }),
				issue("talked", 2, "in_review", { updatedAt: old }),
				issue("todo", 3, "todo"),
				issue("done", 4, "done"),
				issue("request", 5, "in_progress", { intake: true }),
				issue("archived", 6, "in_progress", { archivedAt: NOW }),
			),
			byId({ ...comment("c", "talked", old), updatedAt: NOW - 1 }),
			statuses,
			teams,
			NOW,
		);
		expect(rows.map((row) => [row.key, row.quiet])).toEqual([
			["ENG-2", false],
			["ENG-1", true],
		]);
	});
});

describe("openPullRequests", () => {
	it("leaves out drafts and closed ones, and copes with an issue that is gone", () => {
		const pr = (id: string, state: string, updatedAt: number, issueIds: string[] = []) =>
			({ id, state, updatedAt, issueIds }) as PullRequest;
		const rows = openPullRequests(
			[
				pr("old", "open", 1, ["gone"]),
				pr("new", "open", 2, ["gone", "i"]),
				pr("draft", "draft", 3),
				pr("merged", "merged", 4),
			],
			byId(issue("i", 7, "todo")),
			teams,
		);
		expect(rows.map((row) => [row.pullRequest.id, row.issue?.key ?? null])).toEqual([
			["new", "ENG-7"],
			["old", null],
		]);
	});
});

describe("finished", () => {
	const moved = (id: string, issueId: string, to: string, at: number, from = "todo") =>
		({
			id,
			issueId,
			change: { type: "status", from, to },
			createdAt: at,
			updatedAt: at,
		}) as Activity;

	it("lists each issue once, only within the day and only while it is still done", () => {
		const rows = finished(
			[
				moved("1", "twice", "done", NOW - 500),
				moved("2", "twice", "done", NOW - 100),
				moved("3", "reopened", "done", NOW - 50),
				moved("4", "yesterday", "done", NOW - FINISHED_WITHIN - 1),
				moved("5", "canceled", "canceled", NOW - 10),
				moved("6", "twice", "done", NOW - 5, "done"),
			],
			byId(
				issue("twice", 1, "done"),
				issue("reopened", 2, "in_progress"),
				issue("yesterday", 3, "done"),
				issue("canceled", 4, "canceled"),
			),
			statuses,
			teams,
			NOW,
		);
		expect(rows.map((row) => [row.key, row.at])).toEqual([["ENG-1", NOW - 100]]);
	});
});
