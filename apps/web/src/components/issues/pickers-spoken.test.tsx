// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@gateweave/track-sync-client/react", () => ({ useSyncClient: () => ({}) }));
vi.mock("#/components/workspace/context", () => ({ useWorkspace: () => ({ id: "workspace-1" }) }));
vi.mock("#/lib/queries", () => ({
	useActiveMembers: () => [],
	useProjectList: () => [],
	useTeamCycles: () => [],
	useTeamStatuses: () => [],
	useTeamsById: () => new Map(),
	useLabels: () => [
		{ id: "label-bug", name: "Bug", color: "#f00" },
		{ id: "label-docs", name: "Docs", color: "#00f" },
	],
}));

const { PriorityPicker } = await import("./pickers");
const { LabelMenu } = await import("./labels");

afterEach(async () => {
	cleanup();
	// A closing dialog or menu hands the focus back a moment later, while the page still has to stand.
	await new Promise((resolve) => setTimeout(resolve));
});

// The check beside the chosen value is drawn only; cmdk's aria-selected means "highlighted".
it("says which value of a picker is the current one", () => {
	render(
		<PriorityPicker value={2} onChange={vi.fn()} open onOpenChange={vi.fn()}>
			<button type="button">Priority</button>
		</PriorityPicker>,
	);
	const options = screen.getAllByRole("option");
	const current = options.filter((option) => option.textContent?.includes(", current"));
	expect(current.map((option) => option.textContent)).toEqual([expect.stringContaining("High")]);
});

it("says which labels are applied, so Enter does not take one off unknowingly", () => {
	render(
		<LabelMenu selected={["label-bug"]} onToggle={vi.fn()} open onOpenChange={vi.fn()}>
			<button type="button">Labels</button>
		</LabelMenu>,
	);
	const bug = screen.getAllByRole("option").find((option) => option.textContent?.includes("Bug"));
	const docs = screen.getAllByRole("option").find((option) => option.textContent?.includes("Docs"));
	expect(bug?.textContent).toContain(", applied");
	expect(docs?.textContent).not.toContain(", applied");
});

it('makes "No matches" a status, so it is heard as the list empties', async () => {
	render(
		<PriorityPicker value={2} onChange={vi.fn()} open onOpenChange={vi.fn()}>
			<button type="button">Priority</button>
		</PriorityPicker>,
	);
	fireEvent.change(screen.getByRole("combobox"), { target: { value: "zzzz" } });
	expect((await screen.findByRole("status")).textContent).toBe("No matches");
});
