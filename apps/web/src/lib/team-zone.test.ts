import {
	defaultStatuses,
	type Issue,
	monthsBefore,
	monthsPassed,
	type Team,
} from "@gateweave/track-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatShortDate } from "./dates";
import { matchesFilters } from "./filters";
import { sharedZone } from "./insights";
import { isIssueOverdue, matchesDue } from "./issues";

// 00:30 on 2 January in Auckland, 03:30 on 1 January in Los Angeles.
const NOW = new Date("2027-01-01T11:30:00Z");
const statuses = new Map(defaultStatuses("team", 1).map((status) => [status.id, status]));
const due = { teamId: "team", dueDate: "2027-01-01", status: "backlog" } as Issue;
const teams = (timeZone: string | null) =>
	new Map<string, Pick<Team, "cycles" | "timeZone">>([["team", { cycles: null, timeZone }]]);

afterEach(() => {
	vi.unstubAllEnvs();
});

describe.each(["America/Los_Angeles", "Pacific/Auckland"])("a reader in %s", (viewer) => {
	it("sees what is overdue by the team's day", () => {
		vi.stubEnv("TZ", viewer);
		for (const [zone, overdue] of [
			["America/Los_Angeles", false],
			["Pacific/Auckland", true],
		] as const) {
			expect(isIssueOverdue(due, false, NOW, zone)).toBe(overdue);
			expect(matchesDue(due, false, "overdue", NOW, zone)).toBe(overdue);
			expect(matchesDue(due, false, "week", NOW, zone)).toBe(!overdue);
			expect(matchesFilters(due, { due: "overdue" }, NOW, undefined, statuses, teams(zone))).toBe(
				overdue,
			);
		}
	});

	it("keeps their own day for a team without a zone", () => {
		vi.stubEnv("TZ", viewer);
		expect(isIssueOverdue(due, false, NOW, null)).toBe(viewer === "Pacific/Auckland");
	});

	it("reads the year of a date from another year", () => {
		vi.stubEnv("TZ", viewer);
		const now = Date.parse("2027-03-10T12:00:00Z");
		expect(formatShortDate(Date.parse("2026-03-03T12:00:00Z"), now)).toMatch(/2026$/);
		expect(formatShortDate(Date.parse("2027-03-03T12:00:00Z"), now)).not.toMatch(/2027/);
	});

	it("takes the year and the day from one zone, also after the device moved", async () => {
		vi.stubEnv("TZ", viewer);
		vi.resetModules();
		const dates = await import("./dates");
		const newYear = Date.parse("2027-01-01T11:30:00Z");
		const summer = Date.parse("2027-07-01T12:00:00Z");
		const text = dates.formatShortDate(newYear - 12 * 60 * 60 * 1000, summer);
		vi.stubEnv("TZ", viewer === "Pacific/Auckland" ? "America/Los_Angeles" : "Pacific/Auckland");
		expect(dates.formatShortDate(newYear - 12 * 60 * 60 * 1000, summer)).toBe(text);
		expect(text).toBe(viewer === "Pacific/Auckland" ? "Jan 1" : "Dec 31, 2026");
	});
});

describe("a project's weeks", () => {
	it("are its teams' zone where they share one", () => {
		const zones = new Map<string, Pick<Team, "cycles" | "timeZone">>([
			["a", { cycles: null, timeZone: "Pacific/Auckland" }],
			["b", { cycles: { weeks: 1, timeZone: "Pacific/Auckland" } }],
			["c", { cycles: null, timeZone: "America/Los_Angeles" }],
			["d", { cycles: null }],
		]);
		const of = (...ids: string[]) =>
			sharedZone(
				ids.map((teamId) => ({ teamId })),
				zones,
			);
		expect(of("a", "b")).toBe("Pacific/Auckland");
		expect(of("a", "c")).toBeNull();
		expect(of("a", "d")).toBeNull();
		expect(of()).toBeNull();
	});

	it("are not decided by requests still in intake, which insights leave out", () => {
		const zones = new Map<string, Pick<Team, "cycles" | "timeZone">>([
			["a", { cycles: null, timeZone: "Pacific/Auckland" }],
			["c", { cycles: null, timeZone: "America/Los_Angeles" }],
		]);
		const accepted = { teamId: "a", intake: false };
		expect(sharedZone([accepted, { teamId: "c", intake: true }], zones)).toBe("Pacific/Auckland");
		expect(sharedZone([{ teamId: "c", intake: true }], zones)).toBeNull();
	});
});

describe("calendar months", () => {
	it("are not thirty days each", () => {
		const at = (day: string) => Date.parse(`${day}T09:00:00Z`);
		expect(monthsBefore(at("2028-01-01"), 12)).toBe(at("2027-01-01"));
		expect(monthsBefore(at("2027-03-31"), 1)).toBe(at("2027-02-28"));
		expect(monthsBefore(at("2028-02-29"), 12)).toBe(at("2027-02-28"));
		expect(monthsBefore(at("2027-01-15"), 1)).toBe(at("2026-12-15"));
	});

	it("stay passed once they have passed", () => {
		const hour = 60 * 60 * 1000;
		for (const since of ["2027-01-29T12:00:00Z", "2027-01-31T01:00:00Z", "2027-02-28T12:00:00Z"]) {
			const touched = Date.parse(since);
			let passed = false;
			for (let now = touched; now < touched + 40 * 24 * hour; now += hour) {
				const next = monthsPassed(touched, 1, now);
				expect(passed && !next, `${since} at ${new Date(now).toISOString()}`).toBe(false);
				passed = next;
			}
			expect(passed).toBe(true);
		}
	});
});
