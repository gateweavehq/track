import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	displayFromSearch,
	filtersFromSearch,
	issuePageSearch,
	searchFromDisplay,
	searchFromFilters,
} from "./views";

describe("issuePageSearch", () => {
	it("reads the view and the filters", () => {
		expect(
			v.parse(issuePageSearch, {
				view: "board",
				labels: ["label-bug", "label-docs"],
				due: "overdue",
			}),
		).toEqual({
			view: "board",
			labels: ["label-bug", "label-docs"],
			due: "overdue",
		});
		expect(v.parse(issuePageSearch, {})).toEqual({});
	});

	it("drops malformed values instead of failing the page", () => {
		expect(
			v.parse(issuePageSearch, {
				view: "gantt",
				labels: "label-bug",
				due: "soon",
				other: "kept out",
			}),
		).toEqual({ view: undefined, labels: undefined, due: undefined });
		expect(v.parse(issuePageSearch, { labels: [42] }).labels).toBeUndefined();
		expect(v.parse(issuePageSearch, { labels: Array(51).fill("label") }).labels).toBeUndefined();
	});
});

describe("filters in the search params", () => {
	it("reads every filter under its short name, and writes them back", () => {
		const search = v.parse(issuePageSearch, {
			status: ["todo", "in_progress"],
			priority: [1, 2],
			assignee: [null, "u1"],
			project: ["p1"],
			cycle: ["current", null, "c1"],
			team: ["t1"],
			labels: ["bug"],
			due: "week",
		});
		const filters = filtersFromSearch(search);
		expect(filters).toEqual({
			statuses: ["todo", "in_progress"],
			priorities: [1, 2],
			assigneeIds: [null, "u1"],
			projectIds: ["p1"],
			cycles: ["current", null, "c1"],
			teamIds: ["t1"],
			labelIds: ["bug"],
			due: "week",
		});
		expect(searchFromFilters(filters)).toEqual({ ...search, view: undefined });
	});

	it("names every filter when writing, so merging clears the ones that went", () => {
		expect(searchFromFilters({ statuses: ["done"] })).toEqual({
			team: undefined,
			status: ["done"],
			priority: undefined,
			assignee: undefined,
			project: undefined,
			cycle: undefined,
			labels: undefined,
			due: undefined,
		});
	});

	it("keeps a status key no team has, since teams name their own", () => {
		expect(v.parse(issuePageSearch, { status: ["qa"] }).status).toEqual(["qa"]);
	});

	it("drops a filter it cannot read", () => {
		expect(
			v.parse(issuePageSearch, { status: ["Not a key"], priority: [9], assignee: [] }),
		).toEqual({
			status: undefined,
			priority: undefined,
			assignee: undefined,
		});
	});
});

describe("display options in the search params", () => {
	it("reads them under short names, and writes them back", () => {
		const search = v.parse(issuePageSearch, {
			group: "assignee",
			order: "dueDate",
			props: ["id", "labels"],
			columns: ["id", "title", "status"],
			sort: "dueDate.desc",
		});
		const display = displayFromSearch(search);
		expect(display).toEqual({
			groupBy: "assignee",
			orderBy: "dueDate",
			properties: ["id", "labels"],
			columns: ["id", "title", "status"],
			sort: { column: "dueDate", direction: "desc" },
		});
		expect(searchFromDisplay(display)).toEqual({ ...search, view: undefined });
	});

	it("drops what it cannot read, and the defaults", () => {
		const search = v.parse(issuePageSearch, {
			group: "team",
			order: "title",
			props: ["nope"],
			columns: "title",
			sort: "labels.asc",
		});
		expect(displayFromSearch(search)).toEqual({});
		expect(
			displayFromSearch(v.parse(issuePageSearch, { group: "status", order: "manual" })),
		).toEqual({});
	});

	it("names every option when writing, so merging clears the ones that went", () => {
		expect(searchFromDisplay({ groupBy: "project" })).toEqual({
			group: "project",
			order: undefined,
			props: undefined,
			columns: undefined,
			sort: undefined,
		});
		expect(Object.keys(searchFromDisplay({})).sort()).toEqual([
			"columns",
			"group",
			"order",
			"props",
			"sort",
		]);
	});

	it("leaves filters and display options out of each other's way", () => {
		expect(Object.keys(searchFromFilters({}))).not.toContain("group");
	});
});
