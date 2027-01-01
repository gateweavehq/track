import { expect, it } from "vitest";
import { activeFilters, lostFilters } from "./filters";

const targets = {
	teams: new Map(),
	members: new Map(),
	projects: new Map(),
	cycles: new Map(),
	labels: new Map([["label-1", {}]]),
};

it("knows when a filter names something that is gone", () => {
	const lost = (labelIds: string[]) =>
		lostFilters({ labelIds }, activeFilters({ labelIds }, targets));
	expect(lost(["label-1"])).toBe(false);
	expect(lost(["label-1", "label-1"])).toBe(false);
	expect(lost(["label-2"])).toBe(true);
	expect(lost(["label-1", "label-2"])).toBe(true);
});
