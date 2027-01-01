import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { type MutationInput, monthsBefore, SYSTEM_ACTOR_ID } from "@gateweave/track-protocol";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it, vi } from "vitest";
import type { MemberProfile } from "../src";
import {
	AUTOMATION_BATCH,
	AUTOMATION_INTERVAL_MS,
	automationsDueNow,
	nextAutomationsAt,
	runAutomations,
} from "../src/automations";
import * as schema from "../src/db/schema";
import { freshWorkspace, storedHistory, type Workspace } from "./client";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const TEAM_ID = "team-1";
const DAY = 24 * 60 * 60 * 1000;

async function setup() {
	const workspace = freshWorkspace();
	for (const member of [owner, alice]) await workspace.syncMember(member);
	let n = 0;
	const as = async (member: MemberProfile, mutation: MutationInput) =>
		workspace.mutate(member, `client-${member.id}`, `m-${++n}`, mutation);
	const ok = async (member: MemberProfile, mutation: MutationInput) => {
		const result = await as(member, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await ok(owner, { name: "team.create", args: { id: TEAM_ID, key: "ENG", name: "Engineering" } });
	// Alice files the issues, so she follows them and would hear of anyone's change to them.
	const issue = (id: string, status: string) =>
		ok(alice, {
			name: "issue.create",
			args: { id, teamId: TEAM_ID, title: `Issue ${id}`, status, sortOrder: "a0" },
		} as MutationInput);
	// The alarm the change wakes would run the automations on the real clock. The tests run them
	// at times of their own instead, so they turn it off, and age issues after it, where they can.
	// A run the change already started must end first: deleting the alarm does not stop it, and
	// it would archive issues aged meanwhile at the real time.
	const automate = async (patch: {
		archiveAfterMonths?: number | null;
		closeAfterMonths?: number | null;
	}) => {
		await ok(owner, { name: "team.update", args: { id: TEAM_ID, patch } });
		await runDurableObjectAlarm(workspace);
		// A run ends by setting the next alarm, ahead of now.
		await vi.waitFor(async () => {
			const alarm = await runInDurableObject(workspace, (_, state) => state.storage.getAlarm());
			expect(alarm).toBeGreaterThan(Date.now());
		});
		await runInDurableObject(workspace, (_, state) => state.storage.deleteAlarm());
	};

	// Each run comes two days after the last, so it is always due.
	let clock = Date.now();
	const run = () => {
		clock += 2 * DAY;
		const at = clock;
		return runInDurableObject(workspace, (_, state) =>
			state.storage.transactionSync(() => runAutomations(drizzle(state.storage, { schema }), at)),
		);
	};
	/** Makes the issues look last touched this many months (and a day) before the next run. */
	const age = (months: number, ...ids: string[]) =>
		runInDurableObject(workspace, (_, state) => {
			const updatedAt = monthsBefore(clock + 2 * DAY, months) - DAY;
			const db = drizzle(state.storage, { schema });
			// A Durable Object binds at most 100 values in a statement.
			for (let i = 0; i < ids.length; i += 50) {
				const chunk = ids.slice(i, i + 50);
				db.update(schema.issues).set({ updatedAt }).where(inArray(schema.issues.id, chunk)).run();
			}
		});
	/** Runs the automations at a time of the test's own, with these issues last touched at theirs. */
	const runAt = (now: string, touched: [ids: string[], at: string][]) =>
		runInDurableObject(workspace, (_, state) => {
			const db = drizzle(state.storage, { schema });
			for (const [ids, at] of touched) {
				for (let i = 0; i < ids.length; i += 50) {
					db.update(schema.issues)
						.set({ updatedAt: Date.parse(at) })
						.where(inArray(schema.issues.id, ids.slice(i, i + 50)))
						.run();
				}
			}
			automationsDueNow(db, 0);
			return state.storage.transactionSync(() => runAutomations(db, Date.parse(now)));
		});
	const issues = async () => {
		const snapshot = await workspace.snapshot(owner);
		return new Map(snapshot.issues.map((each) => [each.id, each]));
	};
	return { workspace, as, issue, automate, run, runAt, age, issues, now: () => clock };
}

async function nextAt(workspace: Workspace) {
	return runInDurableObject(workspace, (_, state) =>
		nextAutomationsAt(drizzle(state.storage, { schema })),
	);
}

/** Archived issues' history stays out of snapshots, so this reads what the workspace stores. */
const historyOf = storedHistory;

describe("team automations", () => {
	it("close issues nobody started that sat untouched past the team's wait, as Track", async () => {
		const { workspace, issue, automate, run, age, issues } = await setup();
		await issue("backlog-old", "backlog");
		await issue("todo-old", "todo");
		await issue("started-old", "in_progress");
		await issue("backlog-recent", "backlog");
		expect(await nextAt(workspace)).toBeNull();
		await automate({ closeAfterMonths: 3 });
		await age(4, "backlog-old", "todo-old", "started-old");
		await age(2, "backlog-recent");
		await run();
		const after = await issues();
		expect(after.get("backlog-old")).toMatchObject({ status: "canceled", archivedAt: null });
		expect(after.get("todo-old")).toMatchObject({ status: "canceled", archivedAt: null });
		// Started work is not abandoned, however long it takes, and two months is not three.
		expect(after.get("started-old")?.status).toBe("in_progress");
		expect(after.get("backlog-recent")?.status).toBe("backlog");

		expect(await historyOf(workspace, "backlog-old")).toContainEqual(
			expect.objectContaining({
				actorId: SYSTEM_ACTOR_ID,
				change: { type: "status", from: "backlog", to: "canceled" },
			}),
		);
		// The team's rule closed it, not a person: the people following it hear nothing.
		const inbox = (await workspace.snapshot(alice)).inbox;
		expect(inbox.find((item) => item.issueId === "backlog-old")).toBeUndefined();
	});

	// The panel says "untouched": a comment touches its issue, so one still discussed stays open.
	it("leave open an issue people still comment on, however old its last change", async () => {
		const { issue, as, automate, run, age, issues } = await setup();
		await issue("discussed", "backlog");
		await issue("quiet", "backlog");
		await automate({ closeAfterMonths: 3 });
		const commented = await as(owner, {
			name: "comment.create",
			args: { id: "comment-fresh", issueId: "discussed", body: "Still happening for us." },
		} as MutationInput);
		expect(commented.ok).toBe(true);
		await age(4, "discussed", "quiet");
		await run();
		const after = await issues();
		expect(after.get("discussed")?.status).toBe("backlog");
		expect(after.get("quiet")?.status).toBe("canceled");
	});

	it("leave requests in intake alone, however long they wait", async () => {
		const { as, automate, run, age, issues } = await setup();
		await as(alice, {
			name: "issue.create",
			args: { id: "request", teamId: TEAM_ID, title: "Request", sortOrder: "a0", intake: true },
		});
		await automate({ closeAfterMonths: 3, archiveAfterMonths: 3 });
		await age(4, "request");
		await run();
		// A request is never closed, so nothing here would archive it either.
		expect((await issues()).get("request")).toMatchObject({ status: "backlog", intake: true });
	});

	it("archive closed issues untouched past the team's wait, and later what they closed", async () => {
		const { workspace, issue, automate, run, age, issues, now } = await setup();
		await issue("done-old", "done");
		await issue("canceled-old", "canceled");
		await issue("done-recent", "done");
		await issue("backlog-old", "backlog");
		await automate({ archiveAfterMonths: 6 });
		await age(7, "done-old", "canceled-old", "backlog-old");
		await age(5, "done-recent");
		await run();
		let after = await issues();
		expect(after.get("done-old")?.archivedAt).toBe(now());
		expect(after.get("canceled-old")?.archivedAt).toBe(now());
		expect(after.get("done-recent")?.archivedAt).toBeNull();
		// Without a rule to close them, open issues stay as they are.
		expect(after.get("backlog-old")).toMatchObject({ status: "backlog", archivedAt: null });
		expect(await historyOf(workspace, "done-old")).toContainEqual(
			expect.objectContaining({
				actorId: SYSTEM_ACTOR_ID,
				change: { type: "archived", archived: true },
			}),
		);
		// Replicas keep it slim, without its history.
		const { activities } = await workspace.snapshot(owner);
		expect(activities.filter((activity) => activity.issueId === "done-old")).toEqual([]);
		expect(after.get("done-old")).not.toHaveProperty("sortOrder");

		// Closing an issue touches it, so it is archived only once the wait has passed again.
		// (The alarm this wakes may close it first, on the real clock; it ends the same either way.)
		await automate({ closeAfterMonths: 6 });
		await run();
		after = await issues();
		expect(after.get("backlog-old")).toMatchObject({ status: "canceled", archivedAt: null });
		await age(7, "backlog-old");
		await run();
		expect((await issues()).get("backlog-old")?.archivedAt).toBe(now());
	});

	it("leave issues alone once turned off, or when the team has no canceled status", async () => {
		const { workspace, as, issue, automate, run, age, issues } = await setup();
		await issue("backlog-old", "backlog");
		await automate({ closeAfterMonths: 3, archiveAfterMonths: 3 });
		await automate({ closeAfterMonths: null, archiveAfterMonths: null });
		await age(4, "backlog-old");
		expect(await nextAt(workspace)).toBeNull();
		await run();
		expect((await issues()).get("backlog-old")?.status).toBe("backlog");

		// Closing them takes a canceled status to close them to.
		const removed = await as(owner, {
			name: "status.delete",
			args: { teamId: TEAM_ID, key: "canceled", moveTo: "done" },
		});
		expect(removed.ok).toBe(true);
		await automate({ closeAfterMonths: 3 });
		await age(4, "backlog-old");
		await run();
		expect((await issues()).get("backlog-old")?.status).toBe("backlog");
	});

	it("work through a large backlog a batch at a time, then wait a day", async () => {
		const { workspace, automate, run, age, issues, now } = await setup();
		const ids = Array.from({ length: AUTOMATION_BATCH + 5 }, (_, i) => `issue-${i}`);
		// Filed inside the object, through the same `mutate` as `issue`: one round trip each was
		// most of this test's time, and enough on a loaded machine to pass five seconds.
		await runInDurableObject(workspace, async (instance) => {
			for (const id of ids) {
				const result = await instance.mutate(alice, `client-${alice.id}`, `m-${id}`, {
					name: "issue.create",
					args: { id, teamId: TEAM_ID, title: `Issue ${id}`, status: "backlog", sortOrder: "a0" },
				});
				if (!result.ok) throw new Error(`issue.create was refused: ${result.message}`);
			}
		});
		await automate({ closeAfterMonths: 3 });
		await age(4, ...ids);
		const closed = async () => {
			const after = await issues();
			return ids.filter((id) => after.get(id)?.status === "canceled").length;
		};

		await run();
		expect(await closed()).toBe(AUTOMATION_BATCH);
		expect(await nextAt(workspace)).toBe(now() + 60_000);

		await run();
		expect(await closed()).toBe(ids.length);
		expect(await nextAt(workspace)).toBe(now() + AUTOMATION_INTERVAL_MS);
	});

	it("keep an issue due past the end of a shorter month", async () => {
		const { issue, automate, runAt, issues } = await setup();
		await issue("february", "backlog");
		await issue("january", "backlog");
		await automate({ closeAfterMonths: 1 });
		const status = async (id: string) => (await issues()).get(id)?.status;

		// A month after 31 January is the last day of February, and not before it.
		const touched: [string[], string][] = [
			[["january"], "2027-01-31T01:00:00Z"],
			[["february"], "2027-02-28T12:00:00Z"],
		];
		await runAt("2027-02-27T23:59:00Z", touched);
		expect(await status("january")).toBe("backlog");
		await runAt("2027-02-28T02:00:00Z", touched);
		expect(await status("january")).toBe("canceled");

		// Due since noon on 28 March, so due in the first hours of the 29th as well.
		await runAt("2027-03-28T11:59:00Z", touched);
		expect(await status("february")).toBe("backlog");
		await runAt("2027-03-29T00:01:00Z", touched);
		expect(await status("february")).toBe("canceled");
	});

	it("reach a due issue behind a whole batch of older ones that are not due yet", async () => {
		const { workspace, issue, automate, runAt, issues } = await setup();
		const waiting = Array.from({ length: AUTOMATION_BATCH }, (_, i) => `waiting-${i}`);
		await issue("due", "backlog");
		await runInDurableObject(workspace, async (instance) => {
			for (const id of waiting) {
				const result = await instance.mutate(alice, `client-${alice.id}`, `m-${id}`, {
					name: "issue.create",
					args: { id, teamId: TEAM_ID, title: `Issue ${id}`, status: "backlog", sortOrder: "a0" },
				});
				if (!result.ok) throw new Error(`issue.create was refused: ${result.message}`);
			}
		});
		await automate({ closeAfterMonths: 1 });
		// Both months end on 28 February: the older issues' at noon, the newer one's at one.
		await runAt("2027-02-28T02:00:00Z", [
			[waiting, "2027-01-28T12:00:00Z"],
			[["due"], "2027-01-31T01:00:00Z"],
		]);
		const after = await issues();
		expect(after.get("due")?.status).toBe("canceled");
		expect(waiting.filter((id) => after.get(id)?.status !== "backlog")).toEqual([]);
	});

	it("are set by admins, a month to two years at a time", async () => {
		const { as } = await setup();
		const update = (member: MemberProfile, patch: Record<string, unknown>) =>
			as(member, { name: "team.update", args: { id: TEAM_ID, patch } } as MutationInput);
		expect(await update(alice, { closeAfterMonths: 3 })).toMatchObject({ ok: false });
		expect(await update(owner, { closeAfterMonths: 0 })).toMatchObject({ ok: false });
		expect(await update(owner, { archiveAfterMonths: 25 })).toMatchObject({ ok: false });
		expect(await update(owner, { archiveAfterMonths: 1.5 })).toMatchObject({ ok: false });
		expect(await update(owner, { archiveAfterMonths: 24 })).toMatchObject({ ok: true });
	});
});
