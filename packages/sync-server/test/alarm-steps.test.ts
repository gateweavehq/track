import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { type AlarmStep, alarmStepProbe, STEP_PAUSE_FIRST_MS } from "../src/workspace-do";
import { freshWorkspace } from "./client";

// A step of the workspace alarm that threw stopped every step after it and the next alarm with it.
const EVERY_RUN: AlarmStep[] = [
	"snapshot-captures",
	"signals",
	"cycles",
	"reminders",
	"automations",
	"recurring",
	"panels",
	"pushes",
	"webhooks",
	"digests",
	"requester-notices",
	"backfill",
];

afterEach(() => vi.restoreAllMocks());

async function runWith(failing: AlarmStep | null) {
	const ws = freshWorkspace();
	// Wake the object, so it exists and has its first alarm.
	await runInDurableObject(ws, () => {});
	const started: AlarmStep[] = [];
	vi.spyOn(alarmStepProbe, "start").mockImplementation((name) => {
		started.push(name);
		if (name === failing) throw new Error("a bad row");
	});
	vi.spyOn(console, "error").mockImplementation(() => {});
	await runInDurableObject(ws, (_, state) => state.storage.setAlarm(Date.now()));
	await runDurableObjectAlarm(ws);
	const alarm = await runInDurableObject(ws, (_, state) => state.storage.getAlarm());
	return { ws, started, alarm };
}

it.each(EVERY_RUN)(
	"a throw in %s leaves every other step to run and the next alarm set",
	async (failing) => {
		const { started, alarm } = await runWith(failing);
		for (const name of EVERY_RUN) expect(started, name).toContain(name);
		expect(alarm).not.toBeNull();
	},
);

it("a step that failed waits for its pause and is not run again at once", async () => {
	const { ws, started } = await runWith("automations");
	expect(started).toContain("automations");
	const pause = await runInDurableObject(ws, (_, state) =>
		state.storage.kv.get<{ until: number; failures: number }>("alarm-step-pause:automations"),
	);
	expect(pause?.failures).toBe(1);
	expect(pause!.until - Date.now()).toBeGreaterThan(STEP_PAUSE_FIRST_MS - 60_000);

	started.length = 0;
	await runInDurableObject(ws, (_, state) => state.storage.setAlarm(Date.now()));
	await runDurableObjectAlarm(ws);
	expect(started).not.toContain("automations");
	expect(started).toContain("reminders");
});

it.each<AlarmStep>(["requester-notices", "backfill"])(
	"a failed %s runs again when its pause ends, not hours later",
	async (failing) => {
		const { ws, alarm } = await runWith(failing);
		const pause = await runInDurableObject(ws, (_, state) =>
			state.storage.kv.get<{ until: number }>(`alarm-step-pause:${failing}`),
		);
		expect(alarm).toBe(pause!.until);
	},
);

it("a failed cleanup of snapshot captures waits for its pause too, and only its step cleans up", async () => {
	const ws = freshWorkspace();
	await runInDurableObject(ws, () => {});
	const key = "snapshot.meta.expired";
	await runInDurableObject(ws, (_, state) => {
		state.storage.kv.put(key, { memberId: "m", until: Date.now() - 1, chunks: 0, bytes: 0 });
	});
	const probe = vi.spyOn(alarmStepProbe, "start").mockImplementation((name) => {
		if (name === "snapshot-captures") throw new Error("a bad row");
	});
	vi.spyOn(console, "error").mockImplementation(() => {});
	await runInDurableObject(ws, (_, state) => state.storage.setAlarm(Date.now()));
	await runDurableObjectAlarm(ws);
	await runInDurableObject(ws, async (_, state) => {
		const pauseKey = "alarm-step-pause:snapshot-captures";
		expect(state.storage.kv.get(key)).toBeDefined();
		expect(await state.storage.getAlarm()).toBe(
			state.storage.kv.get<{ until: number }>(pauseKey)!.until,
		);
		// Once the pause is over, the step cleans it up.
		state.storage.kv.put(pauseKey, { until: Date.now() - 1, failures: 1 });
		await state.storage.setAlarm(Date.now());
	});
	probe.mockImplementation(() => {});
	await runDurableObjectAlarm(ws);
	expect(await runInDurableObject(ws, (_, state) => state.storage.kv.get(key))).toBeUndefined();
});

it("the next alarm is set even when every step throws", async () => {
	const ws = freshWorkspace();
	await runInDurableObject(ws, () => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	// Every step throws: the alarm is set all the same.
	vi.spyOn(alarmStepProbe, "start").mockImplementation(() => {
		throw new Error("everything is broken");
	});
	await runInDurableObject(ws, (_, state) => state.storage.setAlarm(Date.now()));
	await runDurableObjectAlarm(ws);
	expect(await runInDurableObject(ws, (_, state) => state.storage.getAlarm())).not.toBeNull();
});
