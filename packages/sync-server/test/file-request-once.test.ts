import { runInDurableObject } from "cloudflare:test";
import type { MutationInput } from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import type { MemberProfile, WorkspaceDO } from "../src";
import { freshWorkspace } from "./client";

// `fileRequestOnce` files a request in a team's intake unless one with the same title still
// waits there. Agents' reports of a wrong page go through it, so ten agents file one request.

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const agent: MemberProfile = { ...owner, id: "user-agent", name: "Reporter", role: "agent" };
const other: MemberProfile = { ...owner, id: "user-other", name: "Other agent", role: "agent" };
const TEAM = "team-eng";

const request = (id: string, title: string, teamId = TEAM): MutationInput => ({
	name: "issue.create",
	args: { id, teamId, title, sortOrder: `a${id}`, intake: true },
});

async function setup() {
	const workspace = freshWorkspace();
	for (const member of [owner, agent, other]) await workspace.syncMember(member);
	let n = 0;
	const as = async (member: MemberProfile, mutation: MutationInput) => {
		const result = await workspace.mutate(member, "client-setup", `m-setup-${++n}`, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
	};
	await as(owner, { name: "team.create", args: { id: TEAM, key: "ENG", name: "Engineering" } });
	await as(owner, { name: "team.create", args: { id: "team-ops", key: "OPS", name: "Ops" } });
	return { workspace, as };
}

describe("fileRequestOnce", () => {
	it("files a new request when none with the title waits", async () => {
		const { workspace } = await setup();
		const result = await workspace.fileRequestOnce(
			agent,
			"client-agent",
			"m-1",
			request("issue-1", "Wrong page: https://docs.example.com/mcp"),
		);
		expect(result).toMatchObject({ ok: true, existing: null });
		expect(await workspace.issue("issue-1")).toMatchObject({ intake: true, creatorId: agent.id });
	});

	it("finds a waiting request behind more than 200 newer ones", async () => {
		const { workspace, as } = await setup();
		await as(owner, request("issue-old", "Wrong page: https://docs.example.com/mcp"));
		for (let i = 0; i < 201; i++) await as(owner, request(`issue-n${i}`, `Something else ${i}`));
		const result = await workspace.fileRequestOnce(
			agent,
			"client-agent",
			"m-1",
			request("issue-new", "WRONG PAGE: https://docs.example.com/MCP "),
		);
		expect(result).toMatchObject({ ok: true, existing: "issue-old" });
		expect(await workspace.issue("issue-new")).toBeNull();
	});

	it("files once for two callers at the same moment", async () => {
		const { workspace } = await setup();
		const title = "Tool problem: search_issues";
		// Both calls start in the same turn of the object, so neither has written when the other
		// begins: only a look inside the write itself can see the first one's request.
		const results = await runInDurableObject(workspace, (instance: WorkspaceDO) =>
			Promise.all([
				instance.fileRequestOnce(agent, "client-agent", "m-1", request("issue-a", title)),
				instance.fileRequestOnce(other, "client-other", "m-2", request("issue-b", title)),
			]),
		);
		const made = await Promise.all([workspace.issue("issue-a"), workspace.issue("issue-b")]);
		expect(made.filter(Boolean)).toHaveLength(1);
		const [first, second] = results;
		expect(first).toMatchObject({ ok: true, existing: null });
		expect(second).toMatchObject({ ok: true, existing: "issue-a" });
	});

	it("files anew once the earlier request is decided, archived or in another team", async () => {
		const { workspace, as } = await setup();
		const title = "Wrong page: https://docs.example.com/a";
		await as(owner, request("issue-1", title));
		await as(owner, { name: "issue.accept", args: { id: "issue-1" } });
		await as(owner, request("issue-2", title, "team-ops"));
		const result = await workspace.fileRequestOnce(
			agent,
			"client-agent",
			"m-1",
			request("issue-3", title),
		);
		expect(result).toMatchObject({ ok: true, existing: null });
		expect(await workspace.issue("issue-3")).not.toBeNull();
	});

	it("files only a new request in intake, and only for a member", async () => {
		const { workspace } = await setup();
		const plain = {
			name: "issue.create",
			args: { id: "issue-1", teamId: TEAM, title: "Plain", sortOrder: "a1" },
		};
		expect(await workspace.fileRequestOnce(agent, "client-agent", "m-1", plain)).toMatchObject({
			ok: false,
			reason: "invalid",
		});
		expect(
			await workspace.fileRequestOnce(agent, "client-agent", "m-2", {
				name: "label.create",
				args: { id: "label-1", name: "x", color: "#000000" },
			}),
		).toMatchObject({ ok: false, reason: "invalid" });
		expect(await workspace.issue("issue-1")).toBeNull();
	});

	it("refuses a queued request if membership ends before the duplicate check", async () => {
		const { workspace, as } = await setup();
		const title = "Wrong page: x";
		await as(owner, request("issue-1", title));
		const result = await runInDurableObject(workspace, (instance: WorkspaceDO) => {
			const pending = instance.fileRequestOnce(
				agent,
				"client-agent",
				"m-1",
				request("issue-2", title),
			);
			instance.removeMember(agent.id);
			return pending;
		});
		expect(result).toMatchObject({ ok: false, reason: "forbidden" });
		expect(result).not.toHaveProperty("existing");
		expect(await workspace.issue("issue-2")).toBeNull();
	});

	it("replays the first filing before matching its own title after another change", async () => {
		const { workspace, as } = await setup();
		const body = request("issue-1", "Wrong page: x");
		const first = await workspace.fileRequestOnce(agent, "client-agent", "m-1", body);
		expect(first).toMatchObject({ ok: true, existing: null });
		await as(owner, request("issue-2", "Another request"));
		const retry = await workspace.fileRequestOnce(agent, "client-agent", "m-1", body);
		expect(retry).toEqual(first);
	});

	it("refuses a different client reusing a filing id even when the title matches", async () => {
		const { workspace } = await setup();
		const body = request("issue-1", "Wrong page: x");
		const first = await workspace.fileRequestOnce(agent, "client-agent", "m-1", body);
		expect(first).toMatchObject({ ok: true, existing: null });
		const retry = await workspace.fileRequestOnce(other, "client-other", "m-1", body);
		expect(retry).toMatchObject({ ok: false, reason: "invalid" });
		expect(retry).not.toHaveProperty("existing");
	});

	it("keeps a mutation id once, as mutate does", async () => {
		const { workspace } = await setup();
		const body = request("issue-1", "Wrong page: x");
		const first = await workspace.fileRequestOnce(agent, "client-agent", "m-1", body);
		if (!first.ok) throw new Error(first.message);
		// Move the workspace version ahead so the current version cannot pass for the original.
		await workspace.syncMember({ ...other, name: "Renamed" });
		const again = await workspace.fileRequestOnce(
			agent,
			"client-agent",
			"m-1",
			request("issue-2", "Wrong page: y"),
		);
		expect(again).toMatchObject({ ok: true, version: first.version, existing: null });
		expect(await workspace.issue("issue-2")).toBeNull();
	});
});
