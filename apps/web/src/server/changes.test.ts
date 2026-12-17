import { expect, it, vi } from "vitest";
import { handleChanges } from "./changes";

const { workspaceStub } = vi.hoisted(() => ({ workspaceStub: vi.fn() }));
vi.mock("./auth", () => ({ db: {} }));
vi.mock("./auth/agents", () => ({
	findAgentByKey: async () => ({
		status: "live",
		agent: { workspaceId: "one", userId: "watcher" },
	}),
}));
vi.mock("./demo/mode", () => ({ demoEnabled: () => false }));
vi.mock("./workspaces", () => ({
	workspaceStub,
	findMembershipById: async () => ({ profile: { role: "member" } }),
}));

it("denies a role change between key validation and the membership recheck", async () => {
	const response = await handleChanges(
		new Request("https://track.example.com/changes", {
			headers: { authorization: "Bearer test-key" },
		}),
	);
	expect(response.status).toBe(404);
	expect(await response.json()).toEqual({ error: "Not found" });
	expect(workspaceStub).not.toHaveBeenCalled();
});
