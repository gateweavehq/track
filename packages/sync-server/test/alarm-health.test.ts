import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { type AlarmStep, alarmStepProbe, type WorkspaceDO } from "../src/workspace-do";
import { freshWorkspace, settled, type Workspace } from "./client";

// A step of a workspace's alarm that kept failing was only logged, so nobody outside could tell.

afterEach(() => vi.restoreAllMocks());

type Noting = { noteAlarmStep(step: AlarmStep, failing: boolean): Promise<void> };

/** Runs the alarm with every pause over, so a step that failed runs again. */
async function runAlarm(ws: Workspace) {
	await settled(ws);
	await runInDurableObject(ws, (_, state) => {
		for (const [key] of state.storage.kv.list({ prefix: "alarm-step-pause:" })) {
			state.storage.kv.delete(key);
		}
	});
	expect(await runDurableObjectAlarm(ws)).toBe(true);
}

it("takes a note away in a later run when that failed at first", async () => {
	const ws = freshWorkspace();
	await runInDurableObject(ws, () => {});
	const notes: boolean[] = [];
	let reachable = true;
	await runInDurableObject(ws, (instance: WorkspaceDO) => {
		vi.spyOn(instance as unknown as Noting, "noteAlarmStep").mockImplementation(
			async (_, failing) => {
				if (!reachable) throw new Error("D1 is unavailable");
				notes.push(failing);
			},
		);
	});
	vi.spyOn(console, "error").mockImplementation(() => {});
	let broken = true;
	vi.spyOn(alarmStepProbe, "start").mockImplementation((name) => {
		if (broken && name === "automations") throw new Error("a bad row");
	});
	for (let run = 0; run < 3; run++) await runAlarm(ws);
	expect(notes).toEqual([true]);

	broken = false;
	reachable = false;
	await runAlarm(ws);
	await runAlarm(ws);
	// One new failure is not enough for a note, and does not lose the one still to take away.
	broken = true;
	await runAlarm(ws);
	broken = false;
	reachable = true;
	await runAlarm(ws);
	expect(notes).toEqual([true, false]);
	await runAlarm(ws);
	expect(notes).toEqual([true, false]);
});

it("notes a step after three failures in a row, and takes the note away once it works", async () => {
	const ws = freshWorkspace();
	await runInDurableObject(ws, () => {});
	const notes: [AlarmStep, boolean][] = [];
	await runInDurableObject(ws, (instance: WorkspaceDO) => {
		vi.spyOn(instance as unknown as Noting, "noteAlarmStep").mockImplementation(
			async (step, failing) => {
				notes.push([step, failing]);
			},
		);
	});
	vi.spyOn(console, "error").mockImplementation(() => {});
	let broken = true;
	vi.spyOn(alarmStepProbe, "start").mockImplementation((name) => {
		if (broken && name === "automations") throw new Error("a bad row");
	});

	await runAlarm(ws);
	await runAlarm(ws);
	expect(notes).toEqual([]);
	await runAlarm(ws);
	expect(notes).toEqual([["automations", true]]);

	broken = false;
	await runAlarm(ws);
	expect(notes).toEqual([
		["automations", true],
		["automations", false],
	]);
});
