import { expect, it } from "vitest";
import type { MemberProfile } from "../src";
import { freshWorkspace, TestClient } from "./client";

const owner: MemberProfile = {
	id: "windows-owner",
	name: "Windows Owner",
	email: "windows@example.test",
	image: null,
	role: "owner",
};

// The Linux check already proves the rules. This smoke proves the Windows development runtime can
// open workerd, migrate a workspace object, sync it over a socket and write one mutation.
it("opens a workspace, syncs it and writes a mutation", async () => {
	const workspace = freshWorkspace();
	const client = await TestClient.live(workspace, owner);

	await client.apply({
		name: "team.create",
		args: { id: "windows-team", key: "WIN", name: "Windows" },
	});
	await client.apply({
		name: "issue.create",
		args: {
			id: "windows-issue",
			teamId: "windows-team",
			title: "Open on Windows",
			sortOrder: "a0",
		},
	});

	expect(client.ops()).toContainEqual(
		expect.objectContaining({ entity: "team", id: "windows-team", op: "put" }),
	);
	expect(client.ops()).toContainEqual(
		expect.objectContaining({ entity: "issue", id: "windows-issue", op: "put" }),
	);
	client.close();
});
