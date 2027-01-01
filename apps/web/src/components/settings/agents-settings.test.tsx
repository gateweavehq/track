// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentInfo } from "#/lib/agents";
import { AgentsSettings } from "./agents-settings";

vi.mock("@gateweave/track-sync-client/react", () => ({
	useSyncClient: () => ({ mutate: vi.fn() }),
}));
vi.mock("#/components/workspace/context", () => ({ useWorkspace: () => ({ id: "workspace-1" }) }));
vi.mock("#/lib/queries", () => ({
	useMembersById: () => new Map(),
	useTeams: () => [{ id: "team-1", key: "ENG", name: "Engineering" }],
}));

afterEach(cleanup);

const agent = {
	id: "agent-1",
	name: "Triage",
	image: null,
	createdAt: 1,
	keys: [
		{
			id: "key-1",
			start: "gwt_abcdefgh",
			createdAt: 1,
			lastUsedAt: null,
			expiresAt: null,
			teamIds: null,
		},
		{
			id: "key-2",
			start: "gwt_ijklmnop",
			createdAt: 1,
			lastUsedAt: 2,
			expiresAt: Date.now() + 3600_000,
			teamIds: ["team-1"],
		},
	],
} as AgentInfo;

it("shows each agent key's expiry beside its last use", () => {
	render(
		<AgentsSettings
			admin
			agents={[agent]}
			machineClients={[]}
			machineReaders={false}
			mcpUrl="https://track.example.com/mcp"
		/>,
	);
	expect(screen.getByText("No expiry")).toBeTruthy();
	expect(screen.getByText(/^Expires /)).toBeTruthy();
	expect(screen.getByText("Never used")).toBeTruthy();
	expect(screen.getByText("Only ENG")).toBeTruthy();
});
