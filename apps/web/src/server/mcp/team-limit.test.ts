import { describe, expect, it } from "vitest";
import { limitToTeams } from "./team-limit";
import type { WorkspaceAccess } from "./tools";

describe("a project that stops being the key's during a read", () => {
	it("answers no updates", async () => {
		const teams = new Map([["project", ["ours"]]]);
		const workspace = {
			// Another team's issue joins the project while its updates are being read.
			projectUpdates: async () => {
				teams.set("project", ["ours", "theirs"]);
				return [{ id: "update", body: "about both teams" }];
			},
		} as unknown as WorkspaceAccess;
		const limited = limitToTeams(workspace, ["ours"], {
			projectTeams: async () => new Map(teams),
			commentTeam: async () => undefined,
		});

		expect(await limited.projectUpdates("project")).toEqual([]);
	});
});
