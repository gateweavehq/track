// Frozen copy of src/sources.ts as it was before the move to Valibot (AGT-391), kept only so
// valibot-parity.test.ts can hold the Valibot schemas to what these answered. Do not import it
// from src.

import { z } from "zod";
import type {
	RunExecutor,
	RunState,
	RunWaitReason,
	SignalKind,
	SignalSeverity,
	SignalState,
} from "../../src/source-limits";
import {
	EVENT_BODY_MAX,
	EVENT_MAX_BYTES,
	fitsEventBudget,
	fitsRestoreOrigins,
	jsonBytes,
	MAX_REOPENS,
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
	utf8Bytes,
} from "../../src/source-limits";
import { userText } from "./text-schema";

/**
 * A GitHub repository as `owner/name`, in one spelling: a work run's registration names one, and
 * the attempts it hands out carry it to their run signals.
 */
export const githubRepository = z
	.string()
	.trim()
	.toLowerCase()
	.max(200)
	.regex(/^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/);

const link = userText
	.pipe(z.url({ protocol: /^https?$/, normalize: true }))
	.refine((value) => !/^https?:\/\/[^/]*@/.test(value), "Use a URL without credentials");

// The URL validator canonicalizes hosts, ports and schemes, and gives an origin a trailing slash.
const origin = link
	.refine(
		(value) => /^https?:\/\/[^/]+\/$/.test(value),
		"Enter an origin without a path, query or fragment",
	)
	.transform((value) => value.slice(0, -1));

const settingsFields = {
	name: userText
		.trim()
		.min(1)
		.max(64)
		.regex(/^[^\r\n]+$/),
	product: z.enum(SOURCE_PRODUCTS),
	teamId: userText.min(1).max(64),
	lowestSeverity: z.enum(SOURCE_THRESHOLDS),
	closeWhenCleared: z.boolean(),
};
export const sourceUpdateSchema = z.strictObject(settingsFields).partial();
export const sourceSettingsSchema = z.strictObject({
	...settingsFields,
	lowestSeverity: settingsFields.lowestSeverity.default("high"),
	closeWhenCleared: settingsFields.closeWhenCleared.default(false),
	linkOrigins: z.array(origin),
});
export type SourceSettings = z.infer<typeof sourceSettingsSchema>;

const eventTime = z.iso.datetime({ offset: true }).refine((date) => !/\.\d{4}/.test(date));
// A stored timestamp is a nonnegative epoch millisecond, so a run clock set before 1970 is
// refused here rather than failing every export that carries the row.
const storedEventTime = eventTime.refine((date) => Date.parse(date) >= 0);

const eventFields = {
	key: userText.min(1),
	kind: z.enum(SIGNAL_KINDS).default("alert"),
	state: z.enum(SIGNAL_STORED_STATES),
	// Signal ordering uses epoch milliseconds, as do Track's other timestamps.
	sentAt: eventTime,
	// Required for an alert, refused for a run: enforced below.
	severity: z.enum(SIGNAL_SEVERITIES).optional(),
	// Ordinary issues, including an import of this one, accept up to 512 characters.
	title: z.string().transform(plainSourceTitle).pipe(userText.min(1).max(512)),
	type: userText.min(1).optional(),
	subject: userText.min(1).optional(),
	body: userText.max(EVENT_BODY_MAX).optional(),
	url: link.optional(),
	// A run may name the issue it works on, by key such as `ENG-12`; it never files one.
	issue: userText.min(1).max(64).optional(),
	progress: userText.max(200).optional(),
	startedAt: storedEventTime.optional(),
	endedAt: storedEventTime.optional(),
	executor: z.enum(RUN_EXECUTORS).optional(),
	agent: userText.max(64).optional(),
	waitReason: z.enum(RUN_WAIT_REASONS).optional(),
	waitDetail: userText.max(200).optional(),
};

/** Fields only a run carries; an alert that sends one is refused. */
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

export const sourceEventSchema = z.strictObject(eventFields).superRefine((event, ctx) => {
	if (event.kind === "alert") {
		if (event.severity === undefined)
			ctx.addIssue({
				code: "custom",
				message: "An alert needs a severity",
				path: ["severity"],
			});
		for (const field of RUN_ONLY_FIELDS)
			if (event[field] !== undefined)
				ctx.addIssue({
					code: "custom",
					message: `An alert has no ${field}`,
					path: [field],
				});
		if (!(SIGNAL_STATES as readonly string[]).includes(event.state))
			ctx.addIssue({
				code: "custom",
				message: "An alert's state is open, cleared or dismissed",
				path: ["state"],
			});
		return;
	}
	if (event.severity !== undefined)
		ctx.addIssue({ code: "custom", message: "A run has no severity", path: ["severity"] });
	if (event.body !== undefined)
		ctx.addIssue({ code: "custom", message: "A run has no body", path: ["body"] });
	if (!(RUN_STATES as readonly string[]).includes(event.state))
		ctx.addIssue({
			code: "custom",
			message: "A run's state is queued, running, passed, failed or cancelled",
			path: ["state"],
		});
});
export type SourceEvent = z.infer<typeof sourceEventSchema>;

// Retry authority ends seven days after the frozen envelope's send time. Receipts stay through
// that window and a grace period, measured from the same frozen time, so a lost reply can still
// reconcile without a retry extending the envelope's lifetime.
export const FEEDBACK_SEND_WINDOW_DAYS = 7;
export const FEEDBACK_RECEIPT_DAYS = 14;

export const feedbackGrantSettingsSchema = z.strictObject({
	teamId: userText.min(1).max(64),
	/** The fixed request title. Respondent input never chooses it. */
	title: userText.trim().min(1).max(160),
});
export type FeedbackGrantSettings = z.infer<typeof feedbackGrantSettingsSchema>;

const boundedContext = userText.trim().min(1).max(80);
export const feedbackEventSchema = z
	.strictObject({
		kind: z.literal("feedback"),
		generation: userText.min(1).max(64),
		deliveryId: userText.min(1).max(128),
		sentAt: eventTime,
		choice: userText.trim().min(1).max(200).optional(),
		rating: z.int().min(1).max(5).optional(),
		note: userText.max(2_000).optional(),
		product: boundedContext.optional(),
		version: boundedContext.optional(),
		// A public route name or static path. Query strings, fragments and spaces never become context.
		route: userText
			.trim()
			.min(1)
			.max(80)
			.regex(/^(?:[A-Za-z0-9._-]+|\/[A-Za-z0-9/_~.-]*)$/)
			.optional(),
		plan: boundedContext.optional(),
	})
	.superRefine((event, ctx) => {
		if (event.choice === undefined && event.rating === undefined)
			ctx.addIssue({
				code: "custom",
				message: "Feedback needs a choice or rating",
				path: ["choice"],
			});
	});
export type FeedbackEvent = z.infer<typeof feedbackEventSchema>;

const reference = userText.min(1).max(64);
export const exportedSourceSchema = z.object({
	...sourceSettingsSchema.shape,
	lowestSeverity: settingsFields.lowestSeverity,
	closeWhenCleared: settingsFields.closeWhenCleared,
	id: reference,
	assigneeId: reference.nullable(),
});
export const exportedSignalSchema = z.object({
	sourceId: reference,
	// Files written before runs existed carry no kind; they are alerts.
	kind: z.enum(SIGNAL_KINDS).default("alert"),
	key: sourceEventSchema.shape.key,
	type: sourceEventSchema.shape.type.unwrap().nullable(),
	subject: sourceEventSchema.shape.subject.unwrap().nullable(),
	severity: sourceEventSchema.shape.severity.unwrap(),
	state: sourceEventSchema.shape.state,
	url: link.nullable(),
	issueId: reference.nullable(),
	reopens: z.int().min(0).max(MAX_REOPENS),
	firstAt: z.int().nonnegative(),
	changedAt: z.int().nonnegative(),
	progress: userText.max(200).nullish(),
	startedAt: z.int().nonnegative().nullish(),
	endedAt: z.int().nonnegative().nullish(),
	executor: z.enum(RUN_EXECUTORS).nullish(),
	agentName: userText.max(64).nullish(),
	waitReason: z.enum(RUN_WAIT_REASONS).nullish(),
	waitDetail: userText.max(200).nullish(),
	lastContactAt: z.int().nonnegative().nullish(),
	// Files written before attempts were numbered carry none. No upper bound: the claim counts on
	// without one, and a refused signal would stop the whole export.
	attemptNo: z.int().positive().nullish(),
	// Files written before attempts carried their repository have none.
	repository: githubRepository.nullish(),
});
export type ExportedSignal = z.infer<typeof exportedSignalSchema>;
// Include the array separator and reserve room for the gateway's two derived import ids.

// A URL's normal form writes each UTF-8 byte of its path, query or fragment as at most three
// bytes (`%E7`), and a punycode host stays within that. An event's URL is under 16 KiB.
export const STORED_EVENT_URL_MAX_BYTES = 3 * EVENT_MAX_BYTES;

// A restored signal is never larger than one the event path can store, and its key can be
// reached by an event. Track stores key, type, subject, severity and state as sent, and
// JSON.stringify is their shortest encoding, so the smallest event carrying them is exact: the
// shortest title and sending time, and no URL. Track stores the URL in its normal form, which an
// event need not repeat (the next event's URL replaces it), so it is held to the stored bound.
export const restoredSignalSchema = exportedSignalSchema
	.extend({
		url: exportedSignalSchema.shape.url.refine(
			(url) => url === null || utf8Bytes(url) <= STORED_EVENT_URL_MAX_BYTES,
			"Signal URL exceeds what an event can store",
		),
	})
	.refine(
		(row) =>
			fitsEventBudget(
				jsonBytes({
					key: row.key,
					title: "x",
					severity: row.severity,
					state: row.state,
					type: row.type ?? undefined,
					subject: row.subject ?? undefined,
					sentAt: "2000-01-01T00:00:00Z",
				}),
			),
		"Signal exceeds the event size limit",
	)
	.superRefine((row, ctx) => {
		// An old file's rows are alerts; a run's state never passes for one, or the reverse.
		const states: readonly string[] = row.kind === "run" ? RUN_STATES : SIGNAL_STATES;
		if (!states.includes(row.state))
			ctx.addIssue({
				code: "custom",
				message:
					row.kind === "run"
						? "A run's state is queued, running, passed, failed or cancelled"
						: "An alert's state is open, cleared or dismissed",
				path: ["state"],
			});
		// Only a scoped attempt has a number.
		if (row.kind === "alert" && row.attemptNo != null)
			ctx.addIssue({
				code: "custom",
				message: "An alert has no attempt number",
				path: ["attemptNo"],
			});
		if (row.kind === "alert" && row.repository != null)
			ctx.addIssue({
				code: "custom",
				message: "An alert has no repository",
				path: ["repository"],
			});
		// Only a scoped attempt has a repository, and every scoped attempt has its number.
		else if (row.repository != null && row.attemptNo == null)
			ctx.addIssue({
				code: "custom",
				message: "A run with a repository has an attempt number",
				path: ["attemptNo"],
			});
	});

export const RESTORE_ISSUE_MISSING =
	"An issue for this source is not saved yet. Import the same file again to restore it.";

export const sourceRestoreSchema = z.object({
	// Sender order restarts after this, so an event sent before the export stays old.
	exportedAt: z.iso.datetime({ offset: true }),
	source: exportedSourceSchema.refine(
		(source) => fitsRestoreOrigins(source.linkOrigins),
		"Link origins exceed 16 KiB",
	),
	signals: z
		.array(restoredSignalSchema)
		.max(RESTORE_SIGNALS)
		.refine(
			(rows) =>
				rows.reduce((bytes, row) => bytes + restoreSignalBytes(row), 2) <= RESTORE_SIGNAL_BYTES,
			"Signals exceed the restore byte limit",
		),
});
export type SourceRestore = z.infer<typeof sourceRestoreSchema>;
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
