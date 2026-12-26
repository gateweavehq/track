import * as v from "valibot";
import { SOURCE_PRODUCTS, SOURCE_THRESHOLDS } from "../source-limits";
import { isWellFormedText, MALFORMED_TEXT } from "../text";
import { plain } from "./issues";
import { maxChars, minChars } from "./length";

// The runtime's own URL parser, typed here because the protocol's tsconfig knows no DOM.
declare const URL: {
	new (input: string): { href: string; protocol: string };
};

/**
 * A GitHub repository as `owner/name`, in one spelling, as `githubRepository` in `../sources`.
 * Zod's `max` counts code points, so the twin uses `maxChars` rather than Valibot's `maxLength`.
 */
export const githubRepository = v.pipe(
	v.string(),
	v.trim(),
	v.toLowerCase(),
	maxChars(200),
	v.regex(/^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/),
);
const trimmedText = (max: number, min = 0) => {
	const base = [v.string(), v.check(isWellFormedText, MALFORMED_TEXT), v.trim()] as const;
	if (min > 0) return v.pipe(...base, minChars(min), maxChars(max));
	return v.pipe(...base, maxChars(max));
};

const untrimmedText = (max: number, min = 0) => {
	const base = [v.string(), v.check(isWellFormedText, MALFORMED_TEXT)] as const;
	if (min > 0) return v.pipe(...base, minChars(min), maxChars(max));
	return v.pipe(...base, maxChars(max));
};

/** A link a signal may carry, as `link` in `../sources`: user text that is a credentialess URL. */
export const link = v.pipe(
	v.string(),
	v.check(isWellFormedText, MALFORMED_TEXT),
	v.check((input) => {
		try {
			const url = new URL(input.trim());
			return /^https?$/.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
		} catch {
			return false;
		}
	}),
	v.transform((input) => new URL(input.trim()).href),
	v.check((value) => !/^https?:\/\/[^/]*@/.test(value), "Use a URL without credentials"),
);

/** An origin: a link of a bare host, kept without the trailing slash the parser writes. */
export const origin = v.pipe(
	link,
	v.check(
		(value) => /^https?:\/\/[^/]+\/$/.test(value),
		"Enter an origin without a path, query or fragment",
	),
	v.transform((value) => value.slice(0, -1)),
);

export const sourceSettingsEntries = {
	name: v.pipe(trimmedText(64, 1), v.regex(/^[^\r\n]+$/)),
	product: v.picklist(SOURCE_PRODUCTS),
	teamId: untrimmedText(64, 1),
	lowestSeverity: v.picklist(SOURCE_THRESHOLDS),
	closeWhenCleared: v.boolean(),
};

/** What a source's settings edit carries, as `sourceUpdateSchema` in `../sources`. */
export const sourceUpdate = plain(v.partial(v.strictObject(sourceSettingsEntries)));

/** Everything opening a source takes, as `sourceSettingsSchema` in `../sources`. */
export const sourceSettings = plain(
	v.strictObject({
		...sourceSettingsEntries,
		lowestSeverity: v.optional(sourceSettingsEntries.lowestSeverity, "high"),
		closeWhenCleared: v.optional(v.boolean(), false),
		linkOrigins: v.array(origin),
	}),
);

// UTF-8 length, as in `../sources`: a lone surrogate counts three bytes.
function utf8BytesTwin(text: string) {
	let bytes = 0;
	for (const char of text) {
		const code = char.charCodeAt(0);
		bytes += char.length === 2 ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
	}
	return bytes;
}

const intSafe = (min: number, max?: number) =>
	max === undefined
		? v.pipe(
				v.number(),
				v.integer(),
				v.check((input: number) => Number.isSafeInteger(input)),
				v.minValue(min),
			)
		: v.pipe(
				v.number(),
				v.integer(),
				v.check((input: number) => Number.isSafeInteger(input)),
				v.minValue(min),
				v.maxValue(max),
			);

const reference = untrimmedText(64, 1);

/** A source as an export writes it, as `exportedSourceSchema` in `../sources`. */
export const exportedSource = plain(
	v.object({
		...sourceSettingsEntries,
		linkOrigins: v.array(origin),
		id: reference,
		assigneeId: v.nullable(reference),
	}),
);

/** A signal as an export writes it, as `exportedSignalSchema` in `../sources`. */
export const exportedSignal = plain(
	v.object({
		sourceId: reference,
		kind: v.optional(v.picklist(["alert", "run"]), "alert"),
		key: v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT), minChars(1)),
		type: v.nullable(v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT), minChars(1))),
		subject: v.nullable(v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT), minChars(1))),
		severity: v.picklist(["critical", "high", "medium", "low", "unknown"]),
		state: v.picklist([
			"open",
			"cleared",
			"dismissed",
			"queued",
			"running",
			"passed",
			"failed",
			"cancelled",
		]),
		url: v.nullable(link),
		issueId: v.nullable(reference),
		reopens: intSafe(0, 1_000_000),
		firstAt: intSafe(0),
		changedAt: intSafe(0),
		progress: v.nullish(
			v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT), maxChars(200)),
		),
		startedAt: v.nullish(intSafe(0)),
		endedAt: v.nullish(intSafe(0)),
		executor: v.nullish(v.picklist(["agents-hosted", "local-runner", "cloud"])),
		agentName: v.nullish(
			v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT), maxChars(64)),
		),
		waitReason: v.nullish(
			v.picklist(["waiting-for-slot", "runner-offline", "needs-mapping", "budget-limit", "retry"]),
		),
		waitDetail: v.nullish(
			v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT), maxChars(200)),
		),
		lastContactAt: v.nullish(intSafe(0)),
		attemptNo: v.nullish(intSafe(1)),
		repository: v.nullish(githubRepository),
	}),
);
function jsonBytesTwin(value: unknown) {
	return utf8BytesTwin(JSON.stringify(value));
}

const EVENT_MAX_BYTES_TWIN = 16 * 1024;
const STORED_EVENT_URL_MAX_BYTES_TWIN = 3 * EVENT_MAX_BYTES_TWIN;

const RESTORED_STATE_MESSAGES = {
	run: "A run's state is queued, running, passed, failed or cancelled",
	alert: "An alert's state is open, cleared or dismissed",
} as const;

/** A signal as a restore takes it, as `restoredSignalSchema` in `../sources`. */
export const restoredSignal = v.pipe(
	exportedSignal,
	v.rawCheck((context) => {
		const row = context.dataset.value;
		if (!row || typeof row !== "object" || Array.isArray(row)) return;
		const input = row as {
			url?: string | null;
			key?: string;
			severity?: string;
			state?: string;
			type?: string | null;
			subject?: string | null;
			kind?: string;
			attemptNo?: number | null;
			repository?: string | null;
		};
		if (
			typeof input.url === "string" &&
			input.url !== null &&
			utf8BytesTwin(input.url) > STORED_EVENT_URL_MAX_BYTES_TWIN
		)
			context.addIssue({ message: "Signal URL exceeds what an event can store" });
		if (
			typeof input.key === "string" &&
			typeof input.state === "string" &&
			jsonBytesTwin({
				key: input.key,
				title: "x",
				severity: input.severity,
				state: input.state,
				type: input.type ?? undefined,
				subject: input.subject ?? undefined,
				sentAt: "2000-01-01T00:00:00Z",
			}) > EVENT_MAX_BYTES_TWIN
		)
			context.addIssue({ message: "Signal exceeds the event size limit" });
		const kind = input.kind ?? "alert";
		const states: readonly string[] =
			kind === "run"
				? ["queued", "running", "passed", "failed", "cancelled"]
				: ["open", "cleared", "dismissed"];
		if (typeof input.state === "string" && !states.includes(input.state))
			context.addIssue({
				message: kind === "run" ? RESTORED_STATE_MESSAGES.run : RESTORED_STATE_MESSAGES.alert,
			});
		if (kind === "alert" && input.attemptNo != null)
			context.addIssue({ message: "An alert has no attempt number" });
		if (kind === "alert" && input.repository != null)
			context.addIssue({ message: "An alert has no repository" });
		else if (input.repository != null && input.attemptNo == null)
			context.addIssue({ message: "A run with a repository has an attempt number" });
	}),
);
