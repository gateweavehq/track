import { runInDurableObject } from "cloudflare:test";
import {
	dayIn,
	type MutationInput,
	privateId,
	SYSTEM_ACTOR_ID,
	type Team,
} from "@gateweave/track-protocol";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";
import type { MemberProfile } from "../src";
import * as schema from "../src/db/schema";
import { nextReminderAt, remindDue } from "../src/reminders";
import { freshWorkspace, type Workspace } from "./client";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const triage: MemberProfile = { ...owner, id: "user-triage", name: "Triage", role: "agent" };
const TEAM_ID = "team-1";
// Far enough ahead that the alarm, which runs on the real clock, never reminds of it first.
const DUE = "2030-01-01";

async function setup() {
	const workspace = freshWorkspace();
	for (const member of [owner, alice, triage]) await workspace.syncMember(member);
	let n = 0;
	const as = async (member: MemberProfile, mutation: MutationInput) => {
		const result = await workspace.mutate(member, `client-${member.id}`, `m-${++n}`, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await as(owner, { name: "team.create", args: { id: TEAM_ID, key: "ENG", name: "Engineering" } });
	// Alice assigns her issues to herself, so being assigned puts nothing in her inbox.
	const issue = (id: string, fields: Record<string, unknown> = {}) =>
		as(alice, {
			name: "issue.create",
			args: {
				id,
				teamId: TEAM_ID,
				title: `Issue ${id}`,
				sortOrder: "a0",
				assigneeId: alice.id,
				dueDate: DUE,
				...fields,
			},
		} as MutationInput);
	return { workspace, as, issue };
}

async function remindAt(workspace: Workspace, at: number) {
	await runInDurableObject(workspace, (_, state) => {
		state.storage.transactionSync(() => remindDue(drizzle(state.storage, { schema }), at));
	});
}

async function nextAt(workspace: Workspace, now: number) {
	return runInDurableObject(workspace, (_, state) =>
		nextReminderAt(drizzle(state.storage, { schema }), now),
	);
}

async function itemOf(workspace: Workspace, member: MemberProfile, issueId: string) {
	return (await workspace.snapshot(member)).inbox.find((item) => item.issueId === issueId);
}

const utc = (day: string, hour: number, minute = 0) =>
	Date.parse(`${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);

describe("a team's time zone", () => {
	async function inZone(timeZone: string) {
		const fixture = await setup();
		await fixture.as(owner, { name: "team.update", args: { id: TEAM_ID, patch: { timeZone } } });
		return fixture;
	}
	const team = async (workspace: Workspace): Promise<Team | undefined> =>
		(await workspace.snapshot(owner)).teams.find((each) => each.id === TEAM_ID);

	it("reminds of a day that has not ended in Los Angeles, though it has in UTC", async () => {
		const { workspace, issue } = await inZone("America/Los_Angeles");
		// 16:30 on 31 December there, and the due date is that day.
		await issue("issue-1", { dueDate: "2029-12-31" });
		await remindAt(workspace, utc("2030-01-01", 0, 30));
		expect(await itemOf(workspace, alice, "issue-1")).toMatchObject({
			event: { type: "due", on: "2029-12-31" },
		});
	});

	it("reminds at 09:00 where the team is", async () => {
		for (const [zone, at] of [
			["America/Los_Angeles", utc(DUE, 17)],
			["Pacific/Auckland", utc("2029-12-31", 20)],
		] as const) {
			const { workspace, issue } = await inZone(zone);
			await issue("issue-1");
			expect(await nextAt(workspace, utc("2029-12-28", 12))).toBe(at);
		}
	});

	it("is the creator's from the start, and the one its cycles run in", async () => {
		const { workspace, as } = await setup();
		await as(owner, {
			name: "team.create",
			args: { id: "team-2", key: "OPS", name: "Operations", timeZone: "Pacific/Auckland" },
		});
		const made = (await workspace.snapshot(owner)).teams.find((each) => each.id === "team-2");
		expect(made?.timeZone).toBe("Pacific/Auckland");

		const startsOn = dayIn("America/Los_Angeles", Date.now());
		await as(owner, {
			name: "team.update",
			args: {
				id: TEAM_ID,
				patch: { cycles: { weeks: 1, timeZone: "America/Los_Angeles", startsOn } },
			},
		});
		expect((await team(workspace))?.timeZone).toBe("America/Los_Angeles");

		await as(owner, {
			name: "team.update",
			args: { id: TEAM_ID, patch: { timeZone: "Pacific/Auckland" } },
		});
		expect((await team(workspace))?.cycles?.timeZone).toBe("Pacific/Auckland");

		await as(owner, { name: "team.update", args: { id: TEAM_ID, patch: { cycles: null } } });
		expect(await team(workspace)).toMatchObject({
			timeZone: "Pacific/Auckland",
			cycles: null,
		});
	});

	it("stays with a team whose cycles had the only zone when they are turned off", async () => {
		const { workspace, as } = await setup();
		await as(owner, {
			name: "team.update",
			args: {
				id: TEAM_ID,
				patch: {
					cycles: {
						weeks: 1,
						timeZone: "Pacific/Auckland",
						startsOn: dayIn("Pacific/Auckland", Date.now()),
					},
				},
			},
		});
		// As a row from before teams had a zone.
		await runInDurableObject(workspace, (_, state) => {
			drizzle(state.storage, { schema }).update(schema.teams).set({ timeZone: null }).run();
		});
		await as(owner, { name: "team.update", args: { id: TEAM_ID, patch: { cycles: null } } });
		expect((await team(workspace))?.timeZone).toBe("Pacific/Auckland");
	});
});
