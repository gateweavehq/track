// Plain values only: the browser reads these, and the schemas live in sources.ts, so a page that
// needs no schema loads no Zod.
import type { ExportedSignal } from "./sources";

// U1 measures the largest webhook delivery for this request size.
export const EVENT_MAX_BYTES = 16 * 1024;
export const RESTORE_SIGNALS = 2_000;
export const RESTORE_SIGNAL_BYTES = 8 * 1024 * 1024;
// Space for replicated signal fields within an unpaged workspace snapshot.
export const WORKSPACE_RESTORE_SIGNAL_BYTES = 8 * 1024 * 1024;
export const MAX_REOPENS = 1_000_000;
// U1 measures the payload with 4,000 characters of body text.
export const EVENT_BODY_MAX = 4_000;
// Allow sender clocks to lead the object by up to five minutes.
export const EVENT_CLOCK_SKEW_MS = 5 * 60_000;
// U2 measures Guard's largest scan.
export const CALLS_PER_MINUTE = 60;
// The connect endpoints already count bad calls per address over both windows.
export const BAD_KEYS_PER_ADDRESS = { hour: 20, day: 100 } as const;
// U2 measures how many issues one source needs to file.
export const ISSUES_PER_DAY = 30;
// U2 measures how many issues a workspace needs to take.
export const WORKSPACE_ISSUES_PER_DAY = 100;
// U3 measures the oplog and fan-out cost of a write.
export const WRITES_PER_DAY = 300;
// U3 measures the oplog and fan-out cost of stored text.
export const BYTES_PER_DAY = 2 * 1024 * 1024;
// Status's flapping incidents in production set this limit.
export const REOPENS_PER_KEY_PER_DAY = 3;
export const AGENT_ATTEMPTS_BEFORE_HANDOFF = 2;
export const AGENT_ATTEMPT_DAYS = 7;
// Stay under Agents' 20 runs a day.
export const ASSIGNED_PER_DAY = 10;
// U2 measures the number of findings a source keeps open.
export const LIVE_SIGNALS = 500;
// Runs are shorter-lived than alerts: a finished one leaves the replica after 30 days.
export const RUN_KEPT_DAYS = 30;
// Unfinished runs one source holds at once.
export const LIVE_RUNS = 200;
// No measurement fixes the number of sources yet.
export const SOURCES_PER_WORKSPACE = 20;
// No measurement fixes the number of concurrent keys yet.
export const KEYS_PER_SOURCE = 2;
// No measurement fixes the interval between last-heard updates yet (milliseconds).
export const LAST_HEARD_EVERY = 60 * 60 * 1000;
// No measurement fixes the retention period yet.
export const SIGNAL_KEPT_DAYS = 90;

export const SOURCE_PRODUCTS = ["guard", "status", "backup", "agents", "ci", "other"] as const;
export const SOURCE_THRESHOLDS = ["critical", "high", "medium", "low"] as const;
export const SIGNAL_SEVERITIES = [...SOURCE_THRESHOLDS, "unknown"] as const;
export const SIGNAL_STATES = ["open", "cleared", "dismissed"] as const;
export const SIGNAL_KINDS = ["alert", "run"] as const;
/** A run's lifecycle: queued work, then how it ended. */
export const RUN_STATES = ["queued", "running", "passed", "failed", "cancelled"] as const;
/** The run states that still hold a live slot; the rest are finished. */
export const UNFINISHED_RUN_STATES = ["queued", "running"] as const;
/** Every state a signals row can hold: an alert's, or a run's. */
export const SIGNAL_STORED_STATES = [...SIGNAL_STATES, ...RUN_STATES] as const;
/** Who executes a run, as the issue row names it. */
export const RUN_EXECUTORS = ["agents-hosted", "local-runner", "cloud"] as const;
/** Why a queued or waiting run waits, structured so the issue row can say what unblocks it. */
export const RUN_WAIT_REASONS = [
	"waiting-for-slot",
	"runner-offline",
	"needs-mapping",
	"budget-limit",
	"retry",
] as const;
export type SourceProduct = (typeof SOURCE_PRODUCTS)[number];
export type SourceThreshold = (typeof SOURCE_THRESHOLDS)[number];
export type SignalSeverity = (typeof SIGNAL_SEVERITIES)[number];
export type SignalState = (typeof SIGNAL_STATES)[number];
export type SignalKind = (typeof SIGNAL_KINDS)[number];
export type RunState = (typeof RUN_STATES)[number];
export type RunExecutor = (typeof RUN_EXECUTORS)[number];
export type RunWaitReason = (typeof RUN_WAIT_REASONS)[number];

/**
 * Who may claim a registered work request. The registration names one, and a claim from another
 * is refused, so work registered for a cloud run never quietly runs on the local host.
 */
export const WORK_RUN_EXECUTORS = ["local-runner", "cloud"] as const;
export type WorkRunExecutor = (typeof WORK_RUN_EXECUTORS)[number];

// UTF-8 length. A lone surrogate counts three bytes, as the U+FFFD that encoding writes for it.
export function utf8Bytes(text: string) {
	let bytes = 0;
	for (const char of text) {
		const code = char.charCodeAt(0);
		bytes += char.length === 2 ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
	}
	return bytes;
}

export function jsonBytes(value: unknown) {
	return utf8Bytes(JSON.stringify(value));
}

export function restoreSignalBytes(signal: ExportedSignal) {
	const derivedIdLength = "import-".length + 32;
	return (
		jsonBytes(signal) +
		1 +
		Math.max(0, derivedIdLength - signal.sourceId.length) +
		(signal.issueId === null ? 0 : Math.max(0, derivedIdLength - signal.issueId.length))
	);
}

export function fitsRestoreOrigins(origins: string[]) {
	return jsonBytes(origins) <= 16 * 1024;
}

export function fitsEventBudget(size: number) {
	return size <= EVENT_MAX_BYTES;
}
