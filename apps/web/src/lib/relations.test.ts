import { defaultStatuses, type Issue, type IssueRelation } from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import { blockedIssueIds, groupRelations } from "./relations";

const statuses = new Map(defaultStatuses("team", 1).map((status) => [status.id, status]));

function issue(overrides: Partial<Issue>): Issue {
	return {
		id: "id",
		teamId: "team",
		number: 1,
		title: "Title",
		description: null,
		status: "in_progress",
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
		updatedAt: 0,
		archivedAt: null,
		intake: false,
		outboundExcluded: false,
		...overrides,
	};
}

function relation(
	type: IssueRelation["type"],
	issueId: string,
	relatedIssueId: string,
): IssueRelation {
	return {
		id: `${type}:${issueId}:${relatedIssueId}`,
		type,
		issueId,
		relatedIssueId,
		creatorId: "user",
		createdAt: 0,
	};
}

function mapOf(...issues: Issue[]) {
	return new Map(issues.map((item) => [item.id, item]));
}

describe("groupRelations", () => {
	it("shows a blocks relation as blocks on one issue and blocked_by on the other", () => {
		const blocker = issue({ id: "blocker" });
		const blocked = issue({ id: "blocked" });
		const relations = [relation("blocks", "blocker", "blocked")];
		const issues = mapOf(blocker, blocked);

		expect(groupRelations(relations, "blocker", issues)).toEqual([
			{ kind: "blocks", items: [{ relation: relations[0], issue: blocked }] },
		]);
		expect(groupRelations(relations, "blocked", issues)).toEqual([
			{ kind: "blocked_by", items: [{ relation: relations[0], issue: blocker }] },
		]);
	});

	it("shows a duplicate relation as duplicate_of and duplicated_by", () => {
		const duplicate = issue({ id: "duplicate" });
		const original = issue({ id: "original" });
		const relations = [relation("duplicate", "duplicate", "original")];
		const issues = mapOf(duplicate, original);

		expect(groupRelations(relations, "duplicate", issues)).toEqual([
			{ kind: "duplicate_of", items: [{ relation: relations[0], issue: original }] },
		]);
		expect(groupRelations(relations, "original", issues)).toEqual([
			{ kind: "duplicated_by", items: [{ relation: relations[0], issue: duplicate }] },
		]);
	});

	it("returns groups in page order, whatever order the relations are given in", () => {
		const me = issue({ id: "me" });
		const others = ["related", "duplicated", "original", "blocked", "blocker"].map((id) =>
			issue({ id }),
		);
		const relations = [
			relation("related", "me", "related"),
			relation("duplicate", "duplicated", "me"),
			relation("duplicate", "me", "original"),
			relation("blocks", "me", "blocked"),
			relation("blocks", "blocker", "me"),
		];

		const groups = groupRelations(relations, "me", mapOf(me, ...others));

		expect(groups.map((group) => group.kind)).toEqual([
			"blocked_by",
			"blocks",
			"duplicate_of",
			"duplicated_by",
			"related",
		]);
		expect(groups.map((group) => group.items[0]?.issue.id)).toEqual([
			"blocker",
			"blocked",
			"original",
			"duplicated",
			"related",
		]);
	});

	it("leaves out a relation whose other issue is missing from the map", () => {
		const me = issue({ id: "me" });
		const relations = [relation("blocks", "missing", "me")];

		expect(groupRelations(relations, "me", mapOf(me))).toEqual([]);
	});
});

describe("blockedIssueIds", () => {
	it("includes an open issue with an open blocker", () => {
		const blocker = issue({ id: "blocker", status: "in_progress" });
		const blocked = issue({ id: "blocked", status: "todo" });
		const relations = [relation("blocks", "blocker", "blocked")];

		expect(blockedIssueIds(relations, mapOf(blocker, blocked), statuses)).toEqual(
			new Set(["blocked"]),
		);
	});

	it("leaves it out once the blocker is completed or canceled", () => {
		const blocked = issue({ id: "blocked", status: "todo" });
		const relations = [relation("blocks", "blocker", "blocked")];

		for (const status of ["done", "canceled"]) {
			const blocker = issue({ id: "blocker", status });
			expect(blockedIssueIds(relations, mapOf(blocker, blocked), statuses)).toEqual(new Set());
		}
	});

	it("leaves it out once the issue itself is completed or canceled", () => {
		const blocker = issue({ id: "blocker", status: "in_progress" });
		const relations = [relation("blocks", "blocker", "blocked")];

		for (const status of ["done", "canceled"]) {
			const blocked = issue({ id: "blocked", status });
			expect(blockedIssueIds(relations, mapOf(blocker, blocked), statuses)).toEqual(new Set());
		}
	});
});
