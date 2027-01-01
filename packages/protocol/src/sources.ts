import type * as v from "valibot";
import type {
	RunExecutor,
	RunState,
	RunWaitReason,
	SignalKind,
	SignalSeverity,
	SignalState,
} from "./source-limits";
import { EVENT_MAX_BYTES } from "./source-limits";
import type {
	exportedSignal,
	feedbackEvent,
	feedbackGrantSettings,
	sourceEvent,
	sourceRestore,
	sourceSettings,
} from "./valibot/sources";

/**
 * What sources send and what their settings, exports and restores carry. The schemas are
 * Valibot's, in `./valibot/sources`, where each one's contract is written; the names here are the
 * ones the server already reads.
 */
export {
	exportedSignal as exportedSignalSchema,
	exportedSource as exportedSourceSchema,
	feedbackEvent as feedbackEventSchema,
	feedbackGrantSettings as feedbackGrantSettingsSchema,
	githubRepository,
	restoredSignal as restoredSignalSchema,
	sourceEvent as sourceEventSchema,
	sourceRestore as sourceRestoreSchema,
	sourceSettings as sourceSettingsSchema,
	sourceUpdate as sourceUpdateSchema,
} from "./valibot/sources";

export type SourceSettings = v.InferOutput<typeof sourceSettings>;
export type SourceEvent = v.InferOutput<typeof sourceEvent>;

// Retry authority ends seven days after the frozen envelope's send time. Receipts stay through
// that window and a grace period, measured from the same frozen time, so a lost reply can still
// reconcile without a retry extending the envelope's lifetime.
export const FEEDBACK_SEND_WINDOW_DAYS = 7;
export const FEEDBACK_RECEIPT_DAYS = 14;

export type FeedbackGrantSettings = v.InferOutput<typeof feedbackGrantSettings>;
export type FeedbackEvent = v.InferOutput<typeof feedbackEvent>;
export type ExportedSignal = v.InferOutput<typeof exportedSignal>;

// A URL's normal form writes each UTF-8 byte of its path, query or fragment as at most three
// bytes (`%E7`), and a punycode host stays within that. An event's URL is under 16 KiB.
export const STORED_EVENT_URL_MAX_BYTES = 3 * EVENT_MAX_BYTES;

export const RESTORE_ISSUE_MISSING =
	"An issue for this source is not saved yet. Import the same file again to restore it.";

export type SourceRestore = v.InferOutput<typeof sourceRestore>;
export interface RestoreCounts {
	restored: number;
	present: number;
	bound: number;
	dropped: number;
	otherTeam: number;
	alreadyLinked: number;
	overLimit: number;
}

export interface Source extends SourceSettings {
	id: string;
	assigneeId: string | null;
	paused: boolean;
	lastHeardAt: number | null;
}

export interface Signal {
	id: string;
	sourceId: string;
	kind: SignalKind;
	key: string;
	type: string | null;
	subject: string | null;
	severity: SignalSeverity;
	state: SignalState | RunState;
	url: string | null;
	issueId: string | null;
	reopens: number;
	firstAt: number;
	changedAt: number;
	/** A run's short progress line; null for alerts and runs that report none. */
	progress: string | null;
	startedAt: number | null;
	endedAt: number | null;
	executor: RunExecutor | null;
	agentName: string | null;
	waitReason: RunWaitReason | null;
	waitDetail: string | null;
	/** When the server last accepted an event for the signal. */
	lastContactAt: number | null;
	/**
	 * A scoped runner attempt's number within its registration, from 1, so the Runs card can
	 * name it. Null for alerts and for runs a product reports, whose key is their name.
	 */
	attemptNo: number | null;
	/**
	 * The repository a scoped attempt works in, `owner/name`, from its registration, which a
	 * report cannot change. Null for alerts and for runs a product reports.
	 */
	repository: string | null;
}

function plainSourceTitle(title: string) {
	return title
		.replace(/[\r\n\u2028\u2029]+/gu, " ")
		.replace(/[\p{Cc}\u200b]/gu, "")
		.trim();
}

export function escapeSourceText(text: string): string {
	// GitHub-flavored Markdown autolinks again after interpreting backslash escapes. Break its
	// three literal patterns before escaping the punctuation for links, images and mentions.
	return text
		.replace(/(https?)(?=:)/gi, "$1\u200b")
		.replace(/www(?=\.)/gi, "$&\u200b")
		.replaceAll("@", "@\u200b")
		.replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^_`{|}~-]/g, "\\$&")
		.replace(/[\r\n]+/g, " ");
}

export function sourceLimitNotice(name: string, limit: string) {
	return {
		title: plainSourceTitle(`${name} reached ${limit}`),
		description: `Track refused an event from ${escapeSourceText(name)} because it reached ${limit}.`,
	};
}

export function sourceReopenComment(name: string) {
	return escapeSourceText(name) + " reported this signal open again.";
}

export function sourceHandoffComment(name: string, attempts: number[], ownerName: string) {
	const times = attempts
		.slice(-2)
		.map((at) => new Date(at).toISOString())
		.join(" and ");
	return `${sourceReopenComment(name)} After agent attempts at ${times}, the agent was taken off and the issue was assigned to workspace owner ${escapeSourceText(ownerName)}.`;
}

export function sourceIssueText(event: SourceEvent, source: Pick<Source, "name">) {
	const attribution = `Reported by ${escapeSourceText(source.name)}, a connected product, not a member`;
	// A longer fence than any in the body also keeps our mention scanner inside the block.
	const body = event.body ?? "";
	const longest = Array.from(body.matchAll(/~+/g), (match) => match[0].length);
	const fence = "~".repeat(Math.max(2, ...longest) + 1);
	return {
		title: event.title,
		description: body ? `${attribution}\n\n${fence}\n${body}\n${fence}` : attribution,
	};
}
