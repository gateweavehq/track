import { expect, it } from "vitest";
import { agentRunGroup } from "./run-group";

const agent = { workspaceId: "workspace", userId: "member", keyId: "key", slug: "demo" };
const runId = "d06c1a8c-fb13-44bd-80f0-e53f73cfb16d";
const request = (id?: string) =>
	new Request("https://track.example.test/mcp", {
		headers: id === undefined ? undefined : { "X-Gateweave-Run-Id": id },
	});

it("makes an opaque, canonical group for the authenticated workspace, member and key", async () => {
	const req = request(runId);
	const group = await agentRunGroup(req, agent);
	expect(group).toMatch(/^[a-f0-9]{64}$/);
	expect(group).not.toContain(runId);
	expect(await agentRunGroup(request(runId.toUpperCase()), agent)).toBe(group);
	for (const other of [
		{ ...agent, workspaceId: "other-workspace" },
		{ ...agent, userId: "other-member" },
		{ ...agent, keyId: "other-key" },
	]) {
		expect(await agentRunGroup(req, other)).not.toBe(group);
	}
});

it.each([undefined, "", "ordinary-name", `${runId}, ${runId}`, "a".repeat(37)])(
	"leaves an absent or malformed run hint ungrouped",
	async (id) => {
		expect(await agentRunGroup(request(id), agent)).toBeUndefined();
	},
);
