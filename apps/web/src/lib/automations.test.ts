import { defaultStatuses, type Issue, monthsBefore } from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import {
	automationChoices,
	closeTarget,
	dueToArchive,
	dueToClose,
	lastCommentAt,
	monthsLabel,
} from "./automations";

const NOW = 1_800_000_000_000;
const statuses = defaultStatuses("t1", 1);

/** An issue last touched this many months (and a minute) ago. */
function issue(id: string, status: string, months: number, fields: Partial<Issue> = {}): Issue {
	return {
		id,
		teamId: "t1",
		number: 1,
		title: id,
		description: null,
		status,
		priority: 0,
		assigneeId: null,
		projectId: null,
		cycleId: null,
		parentId: null,
		startDate: null,
		dueDate: null,
		estimate: null,
		labelIds: [],
		creatorId: "user",
		sortOrder: "a0",
		version: 1,
		createdAt: 0,
		updatedAt: monthsBefore(NOW, months) - 60_000,
		archivedAt: null,
		intake: false,
		outboundExcluded: false,
		...fields,
	};
}

const ids = (issues: Issue[]) => issues.map((each) => each.id);

describe("team automations", () => {
	const issues = [
		issue("done-old", "done", 6),
		issue("canceled-old", "canceled", 6),
		issue("done-recent", "done", 2),
		issue("done-archived", "done", 6, { archivedAt: NOW - 1 }),
		issue("backlog-old", "backlog", 6),
		issue("todo-old", "todo", 6),
		issue("started-old", "in_progress", 6),
		issue("backlog-recent", "backlog", 2),
	];

	it("archive closed issues nobody touched for the months", () => {
		expect(ids(dueToArchive(issues, statuses, 3, NOW))).toEqual(["done-old", "canceled-old"]);
		expect(ids(dueToArchive(issues, statuses, 1, NOW))).toEqual([
			"done-old",
			"canceled-old",
			"done-recent",
		]);
	});

	it("close issues nobody started, into the first canceled status, when there is one", () => {
		expect(ids(dueToClose(issues, statuses, 3, NOW))).toEqual(["backlog-old", "todo-old"]);
		expect(closeTarget(statuses)?.key).toBe("canceled");
		const noCanceled = statuses.filter((status) => status.category !== "canceled");
		expect(closeTarget(noCanceled)).toBeUndefined();
		expect(dueToClose(issues, noCanceled, 3, NOW)).toEqual([]);
	});

	// A comment touches its issue, as on the server: one still discussed is not untouched.
	it("leave out an issue people still comment on, for closing and for archiving", () => {
		const recent = NOW - 86_400_000;
		const commented = lastCommentAt([
			{ issueId: "backlog-old", createdAt: recent },
			{ issueId: "done-old", createdAt: recent },
			{ issueId: "todo-old", createdAt: NOW - 400 * 86_400_000 },
		]);
		expect(ids(dueToClose(issues, statuses, 3, NOW, commented))).toEqual(["todo-old"]);
		expect(ids(dueToArchive(issues, statuses, 3, NOW, commented))).toEqual(["canceled-old"]);
	});

	it("keep an issue due past the end of a shorter month", () => {
		const touched = (at: string) => [issue("old", "done", 0, { updatedAt: Date.parse(at) })];
		const due = (at: string, now: string) =>
			dueToArchive(touched(at), statuses, 1, Date.parse(now)).length === 1;
		// A month after noon on 28 February is noon on 28 March, and every moment from then on.
		expect(due("2027-02-28T12:00:00Z", "2027-03-28T12:00:00Z")).toBe(false);
		expect(due("2027-02-28T12:00:00Z", "2027-03-28T23:59:00Z")).toBe(true);
		expect(due("2027-02-28T12:00:00Z", "2027-03-29T00:01:00Z")).toBe(true);
		// A month after 31 January is the last day of February.
		expect(due("2027-01-31T01:00:00Z", "2027-02-27T23:59:00Z")).toBe(false);
		expect(due("2027-01-31T01:00:00Z", "2027-02-28T02:00:00Z")).toBe(true);
	});

	it("offer the usual waits, and keep one set some other way", () => {
		expect(automationChoices(null)).toEqual([1, 3, 6, 12, 24]);
		expect(automationChoices(6)).toEqual([1, 3, 6, 12, 24]);
		expect(automationChoices(9)).toEqual([1, 3, 6, 9, 12, 24]);
		expect(monthsLabel(1)).toBe("1 month");
		expect(monthsLabel(12)).toBe("12 months");
	});
});
