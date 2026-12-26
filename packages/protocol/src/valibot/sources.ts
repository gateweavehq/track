import * as v from "valibot";
import {
	EVENT_BODY_MAX,
	fitsRestoreOrigins,
	RESTORE_SIGNAL_BYTES,
	RESTORE_SIGNALS,
	RUN_EXECUTORS,
	RUN_STATES,
	RUN_WAIT_REASONS,
	restoreSignalBytes,
	SIGNAL_KINDS,
	SIGNAL_SEVERITIES,
	SIGNAL_STATES,
	SIGNAL_STORED_STATES,
	SOURCE_PRODUCTS,
	SOURCE_THRESHOLDS,
} from "../source-limits";
import { isWellFormedText, MALFORMED_TEXT } from "../text";
import { isoDateTimeOffset } from "./datetime";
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

/** What a feedback grant takes, as `feedbackGrantSettingsSchema` in `../sources`. */
export const feedbackGrantSettings = plain(
	v.strictObject({ teamId: untrimmedText(64, 1), title: trimmedText(160, 1) }),
);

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
	v.rawCheck<v.InferOutput<typeof exportedSignal>>((context) => {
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

/**
 * Whether a cross-field check should run, as Zod decides for `superRefine`: Zod skips it after a
 * wrong type, a wrong choice or a missing key, but runs it after a field's own check failed. Valibot marks the dataset untyped in that case too, once a trim or other transform
 * after the failed check is skipped, so the kind of the issues decides here, not `typed`.
 */
function refinable(dataset: {
	value: unknown;
	issues?: readonly { kind: string; type: string; expected: string | null }[];
}) {
	const { value } = dataset;
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	// An unknown key does not stop Zod's refinement either.
	const unknownKey = (issue: { type: string; expected: string | null }) =>
		issue.type === "strict_object" && issue.expected === "never";
	return !(dataset.issues ?? []).some((issue) => issue.kind === "schema" && !unknownKey(issue));
}

/** The issue a check found, at `key`, in the shape Valibot's own issues take. */
function at(input: Record<string, unknown>, key: string): [v.ObjectPathItem] {
	return [{ type: "object", origin: "value", input, key, value: input[key] }];
}

// As `eventTime` in `../sources`: no fraction finer than milliseconds.
const eventTime = v.pipe(
	isoDateTimeOffset,
	v.check((date) => !/\.\d{4}/.test(date)),
);
// A stored time is a nonnegative epoch millisecond.
const storedEventTime = v.pipe(
	eventTime,
	v.check((date) => Date.parse(date) >= 0),
);

/** As `plainSourceTitle` in `../sources`: one line, no control characters, trimmed. */
function plainSourceTitle(title: string) {
	return title
		.replace(/[\r\n\u2028\u2029]+/gu, " ")
		.replace(/[\p{Cc}\u200b]/gu, "")
		.trim();
}

const RUN_ONLY_FIELDS = [
	"issue",
	"progress",
	"startedAt",
	"endedAt",
	"executor",
	"agent",
	"waitReason",
	"waitDetail",
] as const;

const sourceEventObject = plain(
	v.strictObject({
		key: untrimmedText(Number.POSITIVE_INFINITY, 1),
		kind: v.optional(v.picklist(SIGNAL_KINDS), "alert"),
		state: v.picklist(SIGNAL_STORED_STATES),
		sentAt: eventTime,
		severity: v.optional(v.picklist(SIGNAL_SEVERITIES)),
		title: v.pipe(
			v.string(),
			v.transform(plainSourceTitle),
			v.check(isWellFormedText, MALFORMED_TEXT),
			minChars(1),
			maxChars(512),
		),
		type: v.optional(untrimmedText(Number.POSITIVE_INFINITY, 1)),
		subject: v.optional(untrimmedText(Number.POSITIVE_INFINITY, 1)),
		body: v.optional(untrimmedText(EVENT_BODY_MAX)),
		url: v.optional(link),
		issue: v.optional(untrimmedText(64, 1)),
		progress: v.optional(untrimmedText(200)),
		startedAt: v.optional(storedEventTime),
		endedAt: v.optional(storedEventTime),
		executor: v.optional(v.picklist(RUN_EXECUTORS)),
		agent: v.optional(untrimmedText(64)),
		waitReason: v.optional(v.picklist(RUN_WAIT_REASONS)),
		waitDetail: v.optional(untrimmedText(200)),
	}),
);

/** What a source sends, as `sourceEventSchema` in `../sources`, its messages word for word. */
export const sourceEvent = v.pipe(
	sourceEventObject,
	v.rawCheck<v.InferOutput<typeof sourceEventObject>>(({ dataset, addIssue }) => {
		if (!refinable(dataset)) return;
		const event = dataset.value as Record<string, unknown> & { kind: string; state: string };
		if (event.kind === "alert") {
			if (event.severity === undefined)
				addIssue({ message: "An alert needs a severity", path: at(event, "severity") });
			for (const field of RUN_ONLY_FIELDS)
				if (event[field] !== undefined)
					addIssue({ message: `An alert has no ${field}`, path: at(event, field) });
			if (!(SIGNAL_STATES as readonly string[]).includes(event.state))
				addIssue({
					message: "An alert's state is open, cleared or dismissed",
					path: at(event, "state"),
				});
			return;
		}
		if (event.severity !== undefined)
			addIssue({ message: "A run has no severity", path: at(event, "severity") });
		if (event.body !== undefined)
			addIssue({ message: "A run has no body", path: at(event, "body") });
		if (!(RUN_STATES as readonly string[]).includes(event.state))
			addIssue({
				message: "A run's state is queued, running, passed, failed or cancelled",
				path: at(event, "state"),
			});
	}),
);

const boundedContext = trimmedText(80, 1);

const feedbackEventObject = plain(
	v.strictObject({
		kind: v.literal("feedback"),
		generation: untrimmedText(64, 1),
		deliveryId: untrimmedText(128, 1),
		sentAt: eventTime,
		choice: v.optional(trimmedText(200, 1)),
		rating: v.optional(intSafe(1, 5)),
		note: v.optional(untrimmedText(2_000)),
		product: v.optional(boundedContext),
		version: v.optional(boundedContext),
		route: v.optional(
			v.pipe(trimmedText(80, 1), v.regex(/^(?:[A-Za-z0-9._-]+|\/[A-Za-z0-9/_~.-]*)$/)),
		),
		plan: v.optional(boundedContext),
	}),
);

/** A feedback answer, as `feedbackEventSchema` in `../sources`. */
export const feedbackEvent = v.pipe(
	feedbackEventObject,
	v.rawCheck<v.InferOutput<typeof feedbackEventObject>>(({ dataset, addIssue }) => {
		if (!refinable(dataset)) return;
		const event = dataset.value as Record<string, unknown>;
		if (event.choice === undefined && event.rating === undefined)
			addIssue({ message: "Feedback needs a choice or rating", path: at(event, "choice") });
	}),
);

/** A source's export as a restore takes it, as `sourceRestoreSchema` in `../sources`. */
export const sourceRestore = plain(
	v.object({
		exportedAt: isoDateTimeOffset,
		source: v.pipe(
			exportedSource,
			v.check((source) => fitsRestoreOrigins(source.linkOrigins), "Link origins exceed 16 KiB"),
		),
		signals: v.pipe(
			v.array(restoredSignal),
			v.maxLength(RESTORE_SIGNALS),
			v.check(
				(rows) =>
					rows.reduce((bytes, row) => bytes + restoreSignalBytes(row), 2) <= RESTORE_SIGNAL_BYTES,
				"Signals exceed the restore byte limit",
			),
		),
	}),
);
