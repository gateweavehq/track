// @vitest-environment happy-dom
import type { Rule } from "@gateweave/track-protocol";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LabelsSettings } from "./labels-settings";

vi.mock("@gateweave/track-sync-client/react", () => ({ useSyncClient: () => ({}) }));
vi.mock("#/components/workspace/context", () => ({
	isAdmin: () => true,
	useMyRole: () => "owner",
}));
const rules = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("#/lib/queries", () => ({
	useLabels: () => [{ id: "label-1", name: "Bug", color: "red" }],
	useIssueCountsByLabel: () => new Map(),
	useRules: () => rules.list as Rule[],
}));

afterEach(cleanup);

it("says how many rules stop with the label", async () => {
	rules.list = [
		{ enabled: true, conditions: [], actions: [{ kind: "addLabel", labelId: "label-1" }] },
		{ enabled: false, conditions: [], actions: [{ kind: "addLabel", labelId: "label-1" }] },
	];
	render(<LabelsSettings />);
	fireEvent.click(screen.getByRole("button", { name: "Delete" }));
	const question = await screen.findByRole("dialog", { name: "Delete Bug?" });
	expect(question.textContent).toContain("1 rule uses it and will do nothing.");
});
