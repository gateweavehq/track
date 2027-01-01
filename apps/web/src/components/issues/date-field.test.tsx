// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useHydrated: () => true }));
vi.mock("#/lib/cycles", () => ({ localZone: () => "Europe/Berlin" }));

const { DateField } = await import("./date-field");

afterEach(cleanup);

const field = (props: { timeZone: string; compact?: boolean }) =>
	render(<DateField label="Due date" value="2027-01-01" onChange={vi.fn()} {...props} />);

it("names the team's zone on a line of its own", () => {
	const page = field({ timeZone: "America/Los_Angeles" });
	const note = page.getByText("America/Los Angeles time");
	expect(note.className).not.toContain("sr-only");
	expect(page.getByLabelText("Due date").getAttribute("aria-describedby")).toBe(note.id);
});

it("keeps a table row's height: the zone is a tooltip and read out, not a line", () => {
	const page = field({ timeZone: "America/Los_Angeles", compact: true });
	const note = page.getByText("America/Los Angeles time");
	expect(note.className).toBe("sr-only");
	expect(page.getByTitle("America/Los Angeles time").contains(note)).toBe(true);
	expect(page.getByLabelText("Due date").getAttribute("aria-describedby")).toBe(note.id);
});

it("says nothing where the zone is the reader's own", () => {
	const page = field({ timeZone: "Europe/Berlin", compact: true });
	expect(page.queryByText(/time$/)).toBeNull();
	expect(page.getByLabelText("Due date").hasAttribute("aria-describedby")).toBe(false);
});
