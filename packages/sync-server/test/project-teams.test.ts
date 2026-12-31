import type { MutationInput } from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import type { MemberProfile } from "../src";
import { freshWorkspace } from "./client";

const owner: MemberProfile = {
	id: "owner",
	role: "owner",
	name: "Owner",
	email: "owner@example.com",
	image: null,
};

describe("the teams of each project", () => {
	// A project's id is the caller's own, so it may be a name every plain object already has.
	it.each(["constructor", "__proto__"])("answers for a project with the id %s", async (id) => {
		const workspace = freshWorkspace();
		await workspace.syncMember(owner);
		let sent = 0;
		const send = async (mutation: MutationInput) => {
			const result = await workspace.mutate(owner, "client", `m-${++sent}`, mutation);
			if (!result.ok) throw new Error(result.message);
		};
		await send({ name: "team.create", args: { id: "team", key: "ENG", name: "Engineering" } });
		await send({ name: "project.create", args: { id, name: "Odd id" } });
		await send({
			name: "issue.create",
			args: { id: "one", teamId: "team", title: "One", projectId: id, sortOrder: "a0" },
		});

		const teams = await workspace.projectTeams();

		expect([...teams]).toEqual([[id, ["team"]]]);
	});
});
