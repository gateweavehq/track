import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MAX_CYCLE_WEEKS } from "../src/cycles";
import {
	GROUP_BYS,
	ISSUE_PROPERTIES,
	ORDER_BYS,
	SORT_COLUMNS,
	TABLE_COLUMNS,
} from "../src/display";
import {
	ISSUE_PRIORITIES,
	MAX_AUTOMATION_MONTHS,
	PROJECT_HEALTHS,
	PROJECT_STATUSES,
} from "../src/domain";
import { RUN_STATES, RUN_WAIT_REASONS } from "../src/source-limits";
import { STATUS_CATEGORIES, STATUS_KEY_PATTERN } from "../src/statuses";
import { MALFORMED_TEXT } from "../src/text";
import * as twin from "../src/valibot";
import { formatIssues, plainRecord } from "../src/valibot";
import { WEBHOOK_EVENTS } from "../src/webhook-events";
import {
	AUDIT_TARGET_TYPES,
	auditPageRequest,
	GATEWAY_AUDIT_ACTIONS,
	gatewayAuditEvent,
} from "./zod-reference/audit";
import { issueDisplay } from "./zod-reference/display-schema";
import { issueFilters } from "./zod-reference/filters-schema";
import {
	archivedIssuesPageRequest,
	archivedIssuesRequest,
	clientMessage,
	helloMessage,
	issueDetailsRequest,
	mutateEnvelope,
	rulePreviewRequest,
} from "./zod-reference/messages-schema";
import {
	commentRouting,
	mutationSchema,
	ruleActionSchema,
	ruleConditionSchema,
	ruleTriggerSchema,
} from "./zod-reference/mutations";
import {
	NOTIFICATION_KINDS,
	NOTIFICATION_LEVELS,
	notificationSettingsPatch,
} from "./zod-reference/notifications";
import { sourceAction } from "./zod-reference/source-settings";
import {
	exportedSignalSchema,
	exportedSourceSchema,
	feedbackEventSchema,
	feedbackGrantSettingsSchema,
	githubRepository,
	restoredSignalSchema,
	sourceEventSchema,
	sourceRestoreSchema,
	sourceSettingsSchema,
	sourceUpdateSchema,
} from "./zod-reference/sources";
import { userText } from "./zod-reference/text-schema";
import { webhookInput, webhookPatch } from "./zod-reference/webhooks";
import {
	claimWorkRunInput,
	findWorkRunInput,
	reconcileWorkRunInput,
	registerWorkRunInput,
	reportWorkRunInput,
} from "./zod-reference/work-runs";

/** Our own messages: where Zod gives one of these, the twin must give it word for word. */
const OUR_MESSAGES = [
	MALFORMED_TEXT,
	"1-7 uppercase letters or digits, starting with a letter",
	"Lowercase letters, digits and underscores, starting with a letter",
	"A lowercase hex color, like #e5484d",
	"A date like 2026-03-31",
	"Not a real calendar date",
	"A request must name at least one recipient.",
	"Use only one of ack_of and supersedes.",
	"An outcome answers a request: name it with ack_of.",
	"Too much detail",
	"Enter an http or https URL",
	"The URL is too long",
	"Choose at least one event",
	"Use a URL without credentials",
	"Use a shorter URL",
	"An alert needs a severity",
	"An alert has no issue",
	"An alert has no progress",
	"An alert has no startedAt",
	"An alert has no executor",
	"An alert has no agent",
	"An alert has no waitReason",
	"An alert's state is open, cleared or dismissed",
	"A run has no severity",
	"A run has no body",
	"A run's state is queued, running, passed, failed or cancelled",
	"Feedback needs a choice or rating",
	"Link origins exceed 16 KiB",
	"Signals exceed the restore byte limit",
	"Signal URL exceeds what an event can store",
	"Signal exceeds the event size limit",
];

/** A seeded generator (mulberry32), so a failure names an input that comes back on every run. */
function generator(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const random = generator(391);
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
const maybe = (make: () => unknown) => (random() < 0.5 ? undefined : make());

const strings = [
	"",
	"a",
	"eng",
	"Bug",
	"review",
	"Review",
	"9lives",
	"x".repeat(64),
	"x".repeat(65),
	"a\0b",
	"broken \ud83d",
	"\udc00",
	"👩🏽‍💻",
	// Lengths straddling a limit where code points and UTF-16 units differ: Zod counts code points.
	"😀".repeat(64),
	"😀".repeat(65),
	`${"😀".repeat(32)}${"x".repeat(32)}`,
	`${"😀".repeat(32)}${"x".repeat(33)}`,
	"👩🏽‍💻".repeat(16),
	"👩🏽‍💻".repeat(17),
	"e\u0301".repeat(32),
	"e\u0301".repeat(33),
	"\ud83d".repeat(64),
	"current",
	"next",
	" padded ",
];
// Values that pass, so that filters with several properties are still accepted often enough.
const ids = ["eng", "a", "x".repeat(64), "😀".repeat(64), "👩🏽‍💻".repeat(16)];
const keys = ["review", "a", "in_progress"];
const id = () => (random() < 0.5 ? pick(ids) : pick(strings));
const key = () => (random() < 0.5 ? pick(keys) : pick(strings));
const scalars = [null, undefined, 0, 1, 4, 5, -1, 1.5, true, "1", {}, [], [1]];
const anything = (): unknown => (random() < 0.6 ? pick(strings) : pick(scalars));
const list = (item: () => unknown, max: number): unknown => {
	if (random() < 0.1) return pick(scalars);
	const length = random() < 0.1 ? max + 1 : Math.floor(random() * 4);
	return Array.from({ length }, item);
};
const objectOr = (make: () => unknown) => () => (random() < 0.05 ? pick(scalars) : make());
const extra = () => (random() < 0.1 ? { extra: anything() } : {});

const filters = objectOr(() => ({
	teamIds: maybe(() => list(id, 50)),
	statuses: maybe(() => list(key, 100)),
	priorities: maybe(() => list(() => pick([0, 1, 2, 3, 4, 5, "1", null]), 5)),
	assigneeIds: maybe(() => list(() => (random() < 0.3 ? null : id()), 100)),
	projectIds: maybe(() => list(() => (random() < 0.3 ? null : id()), 100)),
	cycles: maybe(() => list(() => (random() < 0.3 ? null : id()), 100)),
	labelIds: maybe(() => list(id, 50)),
	due: maybe(() => pick(["overdue", "week", "none", "soon", null, 1])),
	...extra(),
}));
const display = objectOr(() => ({
	groupBy: maybe(() => pick([...GROUP_BYS, "team", null])),
	orderBy: maybe(() => pick([...ORDER_BYS, "title", 1])),
	properties: maybe(() =>
		list(() => pick([...ISSUE_PROPERTIES, "title"]), ISSUE_PROPERTIES.length),
	),
	columns: maybe(() => list(() => pick([...TABLE_COLUMNS, "x"]), TABLE_COLUMNS.length)),
	sort: maybe(() =>
		random() < 0.2
			? anything()
			: { column: pick([...SORT_COLUMNS, "labels"]), direction: pick(["asc", "desc", "up"]) },
	),
	...extra(),
}));
const patch = (): unknown => {
	if (random() < 0.1) return anything();
	const value: Record<string, unknown> = {};
	for (let count = Math.floor(random() * 4); count > 0; count--) {
		value[pick([...NOTIFICATION_KINDS, "digest"])] = pick([...NOTIFICATION_LEVELS, "push", null]);
	}
	return value;
};

const repository = () =>
	pick([
		"owner/repo",
		"Owner/Repo",
		"  owner/repo  ",
		"gateweavehq/track",
		"a/b",
		"owner/",
		"/repo",
		"owner//repo",
		"owner/repo.git",
		"owner/.",
		"owner/..",
		"owner/re po",
		"owner/re_po.ts",
		"x".repeat(100) + "/" + "y".repeat(120),
		"😀/repo",
		"owner/😀",
		"UPPER/REPO",
		"owner-name/repo_name-1.2",
		1,
		null,
		"",
	]);

// The leaves of `../src/mutations` are not exported; these copies are word for word from it.
const wasLeaves = {
	id: z.string().min(1).max(64),
	teamKey: z
		.string()
		.regex(/^[A-Z][A-Z0-9]{0,6}$/, "1-7 uppercase letters or digits, starting with a letter"),
	teamName: userText.trim().min(1).max(64),
	title: userText.trim().min(1).max(512),
	statusName: userText.trim().min(1).max(32),
	labelName: userText.trim().min(1).max(64),
	projectName: userText.trim().min(1).max(64),
	viewName: userText.trim().min(1).max(80),
	description: userText.max(100_000).nullable(),
	sortOrder: z.string().min(1).max(128),
	statusKey: z
		.string()
		.regex(STATUS_KEY_PATTERN, "Lowercase letters, digits and underscores, starting with a letter"),
	statusCategory: z.enum(STATUS_CATEGORIES),
	projectStatus: z.enum(PROJECT_STATUSES),
	projectHealth: z.enum(PROJECT_HEALTHS),
	priority: z.literal(ISSUE_PRIORITIES),
	labelColor: z.string().regex(/^#[0-9a-f]{6}$/, "A lowercase hex color, like #e5484d"),
	estimate: z.number().int().min(0).max(1000),
	automationMonths: z.number().int().min(1).max(MAX_AUTOMATION_MONTHS),
	cycleWeeks: z.number().int().min(1).max(MAX_CYCLE_WEEKS),
	calendarDate: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, "A date like 2026-03-31")
		.refine((value) => {
			const date = new Date(`${value}T00:00:00Z`);
			return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
		}, "Not a real calendar date"),
};

const numberish = () =>
	pick([
		0,
		1,
		5,
		500,
		1000,
		1001,
		-1,
		1.5,
		Number.NaN,
		2 ** 53,
		2 ** 53 + 1,
		null,
		"5",
		undefined,
		12,
	]);
const dateish = () =>
	pick([
		"2026-03-31",
		"2026-02-28",
		"2026-02-30",
		"2024-02-29",
		"2023-02-29",
		"2026-13-01",
		"2026-00-10",
		"2026-1-5",
		"not-a-date",
		"",
		1,
		null,
		"2026-12-31",
		"0000-01-01",
		"9999-12-31",
	]);
const keyish = () =>
	pick(["ENG", "A", "AB1234", "AB12345", "AB123456", "eng", "1ENG", "ENG-1", "", "A1", 1, null]);
const colorish = () =>
	pick(["#e5484d", "#E5484D", "#fff", "#ffffff", "red", "#12345g", "", 1, null, "#a1b2c3"]);
const priorityish = () => pick([...ISSUE_PRIORITIES, "urgent", 0, 1, null, [], ["urgent"]]);
const textish = () =>
	pick([
		"",
		"a",
		"  padded  ",
		"   ",
		"x".repeat(31),
		"x".repeat(32),
		"x".repeat(33),
		"x".repeat(63),
		"x".repeat(64),
		"x".repeat(65),
		"x".repeat(80),
		"x".repeat(81),
		"x".repeat(128),
		"x".repeat(129),
		"x".repeat(512),
		"x".repeat(513),
		"x".repeat(100_000),
		"x".repeat(100_001),
		"😀".repeat(32),
		"😀".repeat(33),
		"\ud83d lone",
		"has\0nul",
		"😀".repeat(64),
		"😀".repeat(65),
		"  😀".repeat(40),
		1,
		null,
		undefined,
		[],
	]);

/** A plausible mutation per variant, sometimes with a field corrupted, dropped or added. */
const VALID_MUTATIONS: [string, () => Record<string, unknown>][] = [
	["team.create", () => ({ id: "t1", key: "ENG", name: "Engineering" })],
	[
		"team.update",
		() => ({
			id: "t1",
			patch: pick([
				{ key: "ENG" },
				{ name: "Engineering" },
				{ cycles: { weeks: 2, timeZone: "Europe/Berlin", startsOn: "2026-01-05" } },
				{ cycles: null },
				{ archiveAfterMonths: 3, closeAfterMonths: 6 },
				{ intakeForm: true },
				{},
				{ key: "bad key!" },
				{ cycles: { weeks: 0, timeZone: "X", startsOn: "2026-02-30" } },
			]),
		}),
	],
	[
		"status.create",
		() => ({
			teamId: "t1",
			key: "in_review",
			name: "In review",
			category: pick(["started", "unstarted", "completed", "canceled"]),
			sortOrder: "a0",
		}),
	],
	[
		"status.update",
		() => ({
			teamId: "t1",
			key: "in_review",
			patch: pick([
				{ name: "Reviewing" },
				{ color: null },
				{ color: "#e5484d" },
				{},
				{ sortOrder: "a1" },
			]),
		}),
	],
	["status.delete", () => ({ teamId: "t1", key: "in_review", moveTo: "done" })],
	[
		"issue.create",
		() => ({
			id: "i1",
			teamId: "t1",
			title: "Write the thing",
			sortOrder: "a0",
			...(random() < 0.5
				? {
						description: "body",
						priority: 2,
						assigneeId: null,
						labelIds: ["l1"],
						intake: true,
						createdAt: 946684800000,
					}
				: {}),
		}),
	],
	[
		"issue.update",
		() => ({
			id: "i1",
			baseVersion: 3,
			patch: pick([
				{ title: "New title" },
				{ description: null },
				{ status: "done" },
				{ priority: 0 },
				{ assigneeId: "u1", estimate: 5 },
				{ startDate: "2026-03-31", dueDate: "2026-02-30" },
				{},
				{ estimate: Number.MAX_SAFE_INTEGER + 1 },
			]),
		}),
	],
	["activity.undo", () => ({ activityId: "a1", issueId: "i1" })],
	[
		"activity.undoBatch",
		() => ({
			issueId: "i1",
			activityIds: pick([["a1", "a2"], ["a1"], ["a1", "a1"], [], ["a1", "a2", "a3"]]),
		}),
	],
	["issue.delete", () => ({ id: "i1" })],
	["issue.archive", () => ({ id: "i1", archived: true })],
	["issue.accept", () => ({ id: "i1" })],
	[
		"issue.decline",
		() => ({
			id: "i1",
			reply: pick([undefined, { id: "c1", body: "No, because" }, { id: "c1", body: "" }]),
		}),
	],
	[
		"issue.approve",
		() => ({
			id: "x1",
			issueId: "i1",
			issueVersion: 4,
			lane: "lane",
			bindingId: "bind",
			expiresAt: 1767225600000,
		}),
	],
	["issue.revokeApproval", () => ({ id: "x1" })],
	[
		"holds.initialize",
		() => ({
			entries: pick([
				[],
				[{ id: "h1", label: "v1.0", kind: "release" }],
				[{ id: "h1", label: "bad label!", kind: "release" }],
				[{ id: "h1", label: "v1", kind: "bogus" }],
			]),
		}),
	],
	["holds.set", () => ({ id: "h1", label: "v1.0", kind: "incident" })],
	["holds.clear", () => ({ id: "h1" })],
	["issue.addLabel", () => ({ id: "i1", labelId: "l1" })],
	["issue.removeLabel", () => ({ id: "i1", labelId: "l1" })],
	["label.create", () => ({ id: "l1", name: "Bug", color: "#e5484d" })],
	[
		"label.update",
		() => ({
			id: "l1",
			patch: pick([{ name: "Bug" }, { color: "#123abc" }, {}, { color: "red" }]),
		}),
	],
	["label.delete", () => ({ id: "l1" })],
	["project.create", () => ({ id: "p1", name: "Project" })],
	[
		"project.update",
		() => ({
			id: "p1",
			patch: pick([
				{ name: "P2" },
				{ status: "started" },
				{ leadId: null },
				{},
				{ targetDate: "2026-02-30" },
			]),
		}),
	],
	["project.delete", () => ({ id: "p1" })],
	[
		"projectUpdate.create",
		() => ({ id: "u1", projectId: "p1", health: "onTrack", body: "update" }),
	],
	[
		"projectUpdate.update",
		() => ({ id: "u1", patch: pick([{ health: "atRisk" }, { body: "x" }, {}]) }),
	],
	["projectUpdate.delete", () => ({ id: "u1" })],
	["cycle.update", () => ({ id: "c1", patch: pick([{ name: "Sprint" }, { name: null }, {}]) })],
	[
		"comment.create",
		() => ({
			id: "c1",
			issueId: "i1",
			body: "hello",
			...(random() < 0.4
				? {
						routing: pick([
							{ type: "question", waiting_on: ["u1"] },
							{ waiting_on: ["u2", "u1", "u2"] },
							{ outcome: "approved" },
							{ ack_of: "c0", supersedes: "c9" },
							{},
							{ type: "question" },
						]),
					}
				: {}),
			...(random() < 0.2 ? { idempotencyFingerprint: pick(["a".repeat(64), "zz", 1]) } : {}),
		}),
	],
	["comment.update", () => ({ id: "c1", body: "edited" })],
	["comment.delete", () => ({ id: "c1" })],
	[
		"relation.create",
		() => ({
			id: "r1",
			type: pick(["blocks", "duplicate", "related", "bogus"]),
			issueId: "i1",
			relatedIssueId: "i2",
		}),
	],
	["relation.delete", () => ({ id: "r1" })],
	[
		"view.create",
		() => ({
			id: "v1",
			name: "My view",
			layout: pick(["list", "board", "bogus"]),
			filters: pick([{}, { teamIds: ["t1"] }]),
		}),
	],
	[
		"view.update",
		() => ({ id: "v1", patch: pick([{ name: "V" }, { personal: true }, { display: null }, {}]) }),
	],
	["view.delete", () => ({ id: "v1" })],
	["template.create", () => ({ id: "tp1", teamId: "t1", name: "Bug template" })],
	[
		"template.update",
		() => ({
			id: "tp1",
			patch: pick([
				{ name: "T" },
				{ title: " Bug: " },
				{ repeat: { every: 2, unit: "week", startsOn: "2026-01-05", timeZone: "Europe/Berlin" } },
				{ repeat: null },
				{ repeat: { every: 0, unit: "bogus", startsOn: "x", timeZone: "Y" } },
				{},
			]),
		}),
	],
	["template.delete", () => ({ id: "tp1" })],
	[
		"agent.update",
		() => ({ id: "ag1", patch: pick([{ proposes: ["issue.create"] }, { proposes: [] }, {}]) }),
	],
	["proposal.accept", () => ({ id: "pr1" })],
	["proposal.dismiss", () => ({ id: "pr1" })],
	["issue.subscribe", () => ({ issueId: "i1", subscribed: false })],
	["team.followIntake", () => ({ teamId: "t1", following: true })],
	[
		"rule.create",
		() => ({
			id: "ru1",
			name: "Auto triage",
			trigger: pick([
				{ kind: "issue.created" },
				{ kind: "issue.updated", fields: ["status"] },
				{ kind: "bogus" },
			]),
			conditions: [],
			actions: pick([
				[{ kind: "setStatus", status: "triage" }],
				[],
				[{ kind: "assign", memberId: null }],
			]),
		}),
	],
	["rule.update", () => ({ id: "ru1", patch: pick([{ enabled: false }, { name: "R" }, {}]) })],
	["rule.delete", () => ({ id: "ru1" })],
	[
		"inbox.update",
		() => ({
			items: pick([[{ issueId: "i1", seen: 1 }], [], [{ issueId: "i1", seen: -1 }]]),
			patch: pick([{ read: true }, { snoozedUntil: null }, { snoozedUntil: 1767225600000 }, {}]),
		}),
	],
];
const mutationInput = objectOr(() => {
	if (random() < 0.04)
		return pick([
			{ name: "bogus", args: {} },
			{ name: "issue.delete" },
			{ args: {} },
			[],
			{ name: 1 },
		]);
	const entry = pick(VALID_MUTATIONS);
	const args = entry[1]();
	if (random() < 0.15) args.extra = pick([1, "x", undefined]);
	if (random() < 0.1 && "id" in args) args.id = pick(["", 1, null]);
	return { name: entry[0], args };
});

const pairs: { name: string; zod: z.ZodType; twin: v.GenericSchema; input: () => unknown }[] = [
	{ name: "userText", zod: userText, twin: twin.userText, input: anything },
	{ name: "issueFilters", zod: issueFilters, twin: twin.issueFilters, input: filters },
	{ name: "issueDisplay", zod: issueDisplay, twin: twin.issueDisplay, input: display },
	{
		name: "notificationSettingsPatch",
		zod: notificationSettingsPatch,
		twin: twin.notificationSettingsPatch,
		input: patch,
	},
	{
		name: "githubRepository",
		zod: githubRepository,
		twin: twin.githubRepository,
		input: repository,
	},
	{ name: "leaf:id", zod: wasLeaves.id, twin: twin.id, input: textish },
	{ name: "leaf:teamKey", zod: wasLeaves.teamKey, twin: twin.teamKey, input: keyish },
	{ name: "leaf:teamName", zod: wasLeaves.teamName, twin: twin.teamName, input: textish },
	{ name: "leaf:title", zod: wasLeaves.title, twin: twin.title, input: textish },
	{ name: "leaf:statusName", zod: wasLeaves.statusName, twin: twin.statusName, input: textish },
	{ name: "leaf:labelName", zod: wasLeaves.labelName, twin: twin.labelName, input: textish },
	{ name: "leaf:projectName", zod: wasLeaves.projectName, twin: twin.projectName, input: textish },
	{ name: "leaf:viewName", zod: wasLeaves.viewName, twin: twin.viewName, input: textish },
	{ name: "leaf:description", zod: wasLeaves.description, twin: twin.description, input: textish },
	{ name: "leaf:sortOrder", zod: wasLeaves.sortOrder, twin: twin.sortOrder, input: textish },
	{ name: "leaf:statusKey", zod: wasLeaves.statusKey, twin: twin.statusKey, input: textish },
	{
		name: "leaf:statusCategory",
		zod: wasLeaves.statusCategory,
		twin: twin.statusCategory,
		input: () => pick([...STATUS_CATEGORIES, "done", 1, null]),
	},
	{
		name: "leaf:projectStatus",
		zod: wasLeaves.projectStatus,
		twin: twin.projectStatus,
		input: () => pick([...PROJECT_STATUSES, "done", 1, null]),
	},
	{
		name: "leaf:projectHealth",
		zod: wasLeaves.projectHealth,
		twin: twin.projectHealth,
		input: () => pick([...PROJECT_HEALTHS, "done", 1, null]),
	},
	{ name: "leaf:priority", zod: wasLeaves.priority, twin: twin.priority, input: priorityish },
	{ name: "leaf:labelColor", zod: wasLeaves.labelColor, twin: twin.labelColor, input: colorish },
	{ name: "leaf:estimate", zod: wasLeaves.estimate, twin: twin.estimate, input: numberish },
	{
		name: "leaf:automationMonths",
		zod: wasLeaves.automationMonths,
		twin: twin.automationMonths,
		input: numberish,
	},
	{ name: "leaf:cycleWeeks", zod: wasLeaves.cycleWeeks, twin: twin.cycleWeeks, input: numberish },
	{
		name: "leaf:calendarDate",
		zod: wasLeaves.calendarDate,
		twin: twin.calendarDate,
		input: dateish,
	},
	{
		name: "commentRouting",
		zod: commentRouting,
		twin: twin.commentRouting,
		input: objectOr(() => ({
			type: maybe(() =>
				pick(["question", "decision", "ack", "status", "design", "review-request", "other", 1]),
			),
			waiting_on: maybe(() =>
				random() < 0.5 ? pick([["u1"], ["u1", "u2", "u1"], [], Array(101).fill("u")]) : anything(),
			),
			requires_reply: maybe(() => pick([true, false, 1])),
			due_at: maybe(() =>
				pick([
					"2026-03-31T10:00:00Z",
					"2026-03-31T10:00:00+03:00",
					"2026-03-31T10:00:00",
					"2026-02-30T10:00:00Z",
					"2026-03-31T10:00:00.123+05:30",
					"not-a-time",
					1,
				]),
			),
			supersedes: maybe(() => pick(["c1", "", 1])),
			ack_of: maybe(() => pick(["c2", "", 1])),
			outcome: maybe(() => pick(["approved", "declined", "blocked", "other", 1])),
			...extra(),
		})),
	},
	{
		name: "ruleTrigger",
		zod: ruleTriggerSchema,
		twin: twin.ruleTrigger,
		input: objectOr(() =>
			pick([
				{ kind: "issue.created" },
				{
					kind: "issue.updated",
					fields: pick([
						["status"],
						["status", "priority", "assignee", "labels", "dueDate"],
						["status", "bogus"],
						["status", "status"],
						[],
						["status", "priority", "assignee", "labels", "dueDate", "status"],
						"nope",
					]),
				},
				{ kind: "issue.updated" },
				{ kind: "comment.created" },
				{ kind: "bogus" },
				{},
				{ kind: "issue.created", extra: 1 },
				[],
			]),
		),
	},
	{
		name: "ruleCondition",
		zod: ruleConditionSchema,
		twin: twin.ruleCondition,
		input: objectOr(() =>
			pick([
				{ kind: "status", is: pick(["triage", "in_progress", "bogus", "", 1]) },
				{ kind: "priority", is: pick(["urgent", "high", "none", "bogus", 1]) },
				{ kind: "assignee", is: pick(["u1", null, "", 1]) },
				{ kind: "team", is: pick(["t1", "", 1]) },
				{ kind: "label", has: pick(["l1", "", 1]) },
				{ kind: "text", contains: pick(["hello", "", "  padded  ", 1]) },
				{ kind: "actor", is: pick(["u1", "", 1]) },
				{ kind: "actorRole", is: pick(["owner", "admin", "member", "agent", "bogus", 1]) },
				{ kind: "bogus" },
				{},
				{ kind: "status", is: "triage", extra: 1 },
			]),
		),
	},
	{
		name: "ruleAction",
		zod: ruleActionSchema,
		twin: twin.ruleAction,
		input: objectOr(() =>
			pick([
				{ kind: "setStatus", status: pick(["triage", "done", "bogus", "", 1]) },
				{ kind: "setPriority", priority: pick(["urgent", "none", "bogus", 1]) },
				{ kind: "assign", memberId: pick(["u1", null, "", 1]) },
				{ kind: "addLabel", labelId: pick(["l1", "", 1]) },
				{ kind: "removeLabel", labelId: pick(["l1", "", 1]) },
				{ kind: "comment", body: pick(["text", "", "  x  ", 1]) },
				{ kind: "moveToCycle", cycleId: pick(["c1", null, "", 1]) },
				{
					kind: "createLinkedIssue",
					templateId: pick(["i1", "", 1]),
					relation: pick(["blocks", "duplicate", "related", "bogus", 1]),
				},
				{ kind: "bogus" },
				{},
				{ kind: "assign", memberId: "u1", extra: 1 },
			]),
		),
	},
	{
		name: "mutationSchema",
		zod: mutationSchema,
		twin: twin.mutationSchema,
		input: mutationInput,
	},
	{
		name: "sourceSettings",
		zod: sourceSettingsSchema,
		twin: twin.sourceSettings,
		input: objectOr(() => {
			if (random() < 0.55)
				return {
					name: "My source",
					product: pick(["guard", "status", "backup", "agents", "ci", "other"]),
					teamId: "team-1",
					linkOrigins: pick([
						[],
						["https://example.com"],
						["https://example.com", "http://other.example/"],
					]),
					...(random() < 0.3
						? { lowestSeverity: pick(["critical", "high", "medium", "low"]) }
						: {}),
					...(random() < 0.3 ? { closeWhenCleared: random() < 0.5 } : {}),
				};
			return {
				name: maybe(() =>
					pick(["My source", "  padded  ", "", "x".repeat(65), "with\nnewline", 1]),
				),
				product: maybe(() => pick(["guard", "status", "bogus", 1])),
				teamId: maybe(() => pick(["team-1", "", "  unpadded  ", 1])),
				lowestSeverity: maybe(() => pick(["critical", "high", "bogus", 1, undefined])),
				closeWhenCleared: maybe(() => pick([true, false, 1, undefined])),
				linkOrigins: maybe(() =>
					pick([
						[],
						["https://example.com"],
						["https://example.com/"],
						["http://EXAMPLE.com:80/path"],
						["https://user@example.com/"],
						["not a url"],
						["https://example.com/path?q=1"],
						[1],
						"no",
					]),
				),
				...extra(),
			};
		}),
	},
	{
		name: "sourceUpdate",
		zod: sourceUpdateSchema,
		twin: twin.sourceUpdate,
		input: objectOr(() => ({
			name: maybe(() => pick(["My source", "", 1])),
			product: maybe(() => pick(["guard", "bogus", 1])),
			teamId: maybe(() => pick(["team-1", "", 1])),
			lowestSeverity: maybe(() => pick(["high", "bogus", 1])),
			closeWhenCleared: maybe(() => pick([true, 1])),
			...extra(),
		})),
	},
	{
		name: "exportedSource",
		zod: exportedSourceSchema,
		twin: twin.exportedSource,
		input: objectOr(() => {
			if (random() < 0.5)
				return {
					name: "Guard",
					product: "guard",
					teamId: "team-1",
					lowestSeverity: "high",
					closeWhenCleared: false,
					linkOrigins: [],
					id: "src-1",
					assigneeId: null,
				};
			return {
				name: maybe(() => pick(["Guard", "", 1])),
				product: maybe(() => pick(["guard", "bogus"])),
				teamId: maybe(() => pick(["team-1", "", 1])),
				lowestSeverity: maybe(() => pick(["high", "bogus", 1])),
				closeWhenCleared: maybe(() => pick([true, 1])),
				linkOrigins: maybe(() => pick([[], ["https://example.com"], ["bad"], "no"])),
				id: maybe(() => pick(["src-1", "", 1])),
				assigneeId: maybe(() => pick([null, "u1", "", 1])),
			};
		}),
	},
	{
		name: "exportedSignal",
		zod: exportedSignalSchema,
		twin: twin.exportedSignal,
		input: objectOr(() => {
			if (random() < 0.5)
				return {
					sourceId: "src-1",
					key: "key-1",
					severity: "high",
					state: "open",
					url: null,
					issueId: null,
					reopens: 0,
					firstAt: 1000,
					changedAt: 2000,
					...(random() < 0.4 ? { kind: "run", state: "running" } : {}),
					...(random() < 0.3
						? {
								type: "scan",
								subject: "host",
								progress: "half",
								attemptNo: 2,
								repository: "acme/site",
							}
						: {}),
				};
			return {
				sourceId: maybe(() => pick(["src-1", "", 1])),
				kind: maybe(() => pick(["alert", "run", "bogus", 1])),
				key: maybe(() => pick(["key-1", "", 1])),
				type: maybe(() => pick([null, "scan", "", 1])),
				subject: maybe(() => pick([null, "host", 1])),
				severity: maybe(() => pick(["high", "unknown", "bogus", null, 1])),
				state: maybe(() => pick(["open", "running", "bogus", 1])),
				url: maybe(() => pick([null, "https://example.com/", "bad", 1])),
				issueId: maybe(() => pick([null, "i1", 1])),
				reopens: maybe(() => pick([0, 5, -1, 1.5, 1e20, "x"])),
				firstAt: maybe(() => pick([0, 1000, -1, 1.5])),
				changedAt: maybe(() => pick([0, 2000, -1])),
				progress: maybe(() => pick([null, "half", undefined, 1])),
				executor: maybe(() => pick([null, "cloud", "bogus", undefined])),
				attemptNo: maybe(() => pick([null, 1, 0, -1, undefined])),
				repository: maybe(() => pick([null, "acme/site", "bad repo", undefined])),
			};
		}),
	},
	{
		name: "restoredSignal",
		zod: restoredSignalSchema,
		twin: twin.restoredSignal,
		input: objectOr(() => {
			if (random() < 0.45)
				return {
					sourceId: "src-1",
					key: "key-1",
					severity: "high",
					state: "open",
					type: null,
					subject: null,
					url: null,
					issueId: null,
					reopens: 0,
					firstAt: 1000,
					changedAt: 2000,
					...(random() < 0.4 ? { kind: "run", state: "running" } : {}),
					...(random() < 0.35 ? { attemptNo: 2, repository: "acme/site" } : {}),
				};
			return {
				sourceId: maybe(() => pick(["src-1", ""])),
				kind: maybe(() => pick(["alert", "run"])),
				key: maybe(() => pick(["key-1", "x".repeat(20000)])),
				severity: maybe(() => pick(["high", "unknown"])),
				state: maybe(() => pick(["open", "running", "dismissed", "passed"])),
				url: maybe(() =>
					pick([null, "https://example.com/", `https://example.com/${"p".repeat(50000)}`]),
				),
				issueId: maybe(() => pick([null, "i1"])),
				reopens: maybe(() => pick([0, 5])),
				firstAt: maybe(() => pick([0, 1000])),
				changedAt: maybe(() => pick([0, 2000])),
				attemptNo: maybe(() => pick([null, 1, 2, undefined])),
				repository: maybe(() => pick([null, "acme/site", undefined])),
			};
		}),
	},
];

/** The inputs of a pair above, to build bigger inputs from. */
const inputOf = (name: string) => {
	const found = pairs.find((pair) => pair.name === name);
	if (!found) throw new Error(`No pair ${name}`);
	return found.input;
};
const integers = [
	0,
	1,
	2,
	50,
	51,
	200,
	-1,
	1.5,
	2 ** 53,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	"1",
	null,
];
const hello = () =>
	random() < 0.45
		? { type: "hello", protocol: pick([1, 2, 7]), clientId: pick(ids), since: pick([0, 5, 1000]) }
		: helloAny();
const helloAny = () => ({
	type: maybe(() => pick(["hello", "hello", "mutate", "bogus", 1])),
	protocol: maybe(() => pick(integers)),
	clientId: maybe(id),
	since: maybe(() => pick(integers)),
	...extra(),
});
const mutate = () => ({
	type: maybe(() => pick(["mutate", "mutate", "hello", 1])),
	id: maybe(id),
	...(random() < 0.7 ? { mutation: anything() } : {}),
	...extra(),
});
const archive = () => ({
	teamId: maybe(() => (random() < 0.4 ? null : id())),
	after: maybe(() => (random() < 0.4 ? null : id())),
	limit: maybe(() => pick(integers)),
	...extra(),
});
const rulePreviewAny = () => ({
	issueId: maybe(id),
	trigger: maybe(inputOf("ruleTrigger")),
	conditions: maybe(() => list(inputOf("ruleCondition"), 10)),
	actions: maybe(() => list(inputOf("ruleAction"), 10)),
	changedFields: maybe(() =>
		list(() => pick(["status", "priority", "assignee", "labels", "dueDate", "bogus"]), 5),
	),
	actorId: maybe(() => (random() < 0.3 ? null : id())),
	...extra(),
});
const auditText = () =>
	pick(["", "x", "x".repeat(320), "x".repeat(321), "😀".repeat(320), "😀".repeat(321), 1]);
const auditDetailValue = () =>
	pick([
		"text",
		"x".repeat(321),
		0,
		-2.5,
		Number.POSITIVE_INFINITY,
		Number.NaN,
		true,
		null,
		["a", "b"],
		["x".repeat(65)],
		Array(12).fill("a"),
		undefined,
		{},
	]);
const auditDetail = () => {
	if (random() < 0.15) return pick(scalars);
	const entries = Math.floor(random() * 10);
	return Object.fromEntries(
		Array.from({ length: entries }, (_, n) => [
			pick([`key${n}`, "x".repeat(33), "😀".repeat(32), `k${n}`]),
			auditDetailValue(),
		]),
	);
};

pairs.push(
	{ name: "helloMessage", zod: helloMessage, twin: twin.helloMessage, input: objectOr(hello) },
	{
		name: "mutateEnvelope",
		zod: mutateEnvelope,
		twin: twin.mutateEnvelope,
		input: objectOr(mutate),
	},
	{
		name: "clientMessage",
		zod: clientMessage,
		twin: twin.clientMessage,
		input: objectOr(() => (random() < 0.5 ? hello() : mutate())),
	},
	{
		name: "issueDetailsRequest",
		zod: issueDetailsRequest,
		twin: twin.issueDetailsRequest,
		input: objectOr(() => ({ issueId: maybe(id), ...extra() })),
	},
	{
		name: "archivedIssuesRequest",
		zod: archivedIssuesRequest,
		twin: twin.archivedIssuesRequest,
		input: objectOr(archive),
	},
	{
		name: "archivedIssuesPageRequest",
		zod: archivedIssuesPageRequest,
		twin: twin.archivedIssuesPageRequest,
		input: objectOr(archive),
	},
	{
		name: "rulePreviewRequest",
		zod: rulePreviewRequest,
		twin: twin.rulePreviewRequest,
		input: objectOr(() =>
			random() < 0.45
				? {
						issueId: pick(ids),
						trigger: { kind: "issue.created" },
						conditions: random() < 0.5 ? [] : [{ kind: "team", is: "t1" }],
						actions: [
							pick([
								{ kind: "assign", memberId: null },
								{ kind: "addLabel", labelId: "l1" },
							]),
						],
						changedFields: random() < 0.5 ? [] : ["status"],
						actorId: random() < 0.5 ? null : "u1",
						...extra(),
					}
				: rulePreviewAny(),
		),
	},
	{
		name: "feedbackGrantSettings",
		zod: feedbackGrantSettingsSchema,
		twin: twin.feedbackGrantSettings,
		input: objectOr(() =>
			random() < 0.45
				? {
						teamId: pick(ids),
						title: pick(["Tell us", "  padded  ", "😀".repeat(160)]),
						...extra(),
					}
				: {
						teamId: maybe(() => pick([...ids, "", " ", "\ud800", "x".repeat(65), 1])),
						title: maybe(() => pick(["", "   ", "x".repeat(161), "😀".repeat(161), "\ud800", 1])),
						...extra(),
					},
		),
	},
	{
		name: "sourceAction",
		zod: sourceAction,
		twin: twin.sourceAction,
		input: objectOr(() => {
			const kind = pick([
				"create",
				"update",
				"pause",
				"assign",
				"grantFeedback",
				"revokeFeedback",
				"delete",
				"makeKey",
				"revokeKey",
				"bogus",
			]);
			const good = random() < 0.6;
			return {
				kind: random() < 0.05 ? undefined : kind,
				...(kind === "create" || random() < 0.05 ? {} : { id: good ? pick(ids) : id() }),
				...(kind === "create" ? { input: inputOf("sourceSettings")() } : {}),
				...(kind === "update" ? { input: inputOf("sourceUpdate")() } : {}),
				...(kind === "pause" ? { paused: good ? random() < 0.5 : pick(scalars) } : {}),
				...(kind === "assign" ? { assigneeId: good ? null : id() } : {}),
				...(kind === "grantFeedback" ? { input: inputOf("feedbackGrantSettings")() } : {}),
				...(kind === "revokeKey" ? { keyId: good ? pick(ids) : id() } : {}),
				...extra(),
			};
		}),
	},
	{
		name: "webhookInput",
		zod: webhookInput,
		twin: twin.webhookInput,
		input: objectOr(() =>
			random() < 0.4
				? {
						url: pick(urls.slice(0, 4)),
						events: [pick(WEBHOOK_EVENTS), pick(WEBHOOK_EVENTS)],
						teamId: random() < 0.5 ? null : pick(ids),
						agentId: null,
					}
				: webhook(),
		),
	},
	{
		name: "webhookPatch",
		zod: webhookPatch,
		twin: twin.webhookPatch,
		input: objectOr(() => webhook()),
	},
	{
		name: "registerWorkRunInput",
		zod: registerWorkRunInput,
		twin: twin.registerWorkRunInput,
		input: objectOr(() =>
			random() < 0.4
				? {
						issue: "ENG-1",
						repository: " Acme/Site ",
						sourceId: pick(ids),
						...(random() < 0.5 ? { executor: "cloud" } : {}),
					}
				: registerAny(),
		),
	},
	{
		name: "findWorkRunInput",
		zod: findWorkRunInput,
		twin: twin.findWorkRunInput,
		input: objectOr(() => ({ issue: maybe(runIssue), ...extra() })),
	},
	{
		name: "reconcileWorkRunInput",
		zod: reconcileWorkRunInput,
		twin: twin.reconcileWorkRunInput,
		input: objectOr(() => ({
			attemptId: random() < 0.3 ? pick(uuids.slice(0, 5)) : maybe(uuid),
			state: maybe(() => pick(["passed", "failed", "cancelled", "running", 1])),
			...extra(),
		})),
	},
	{
		name: "claimWorkRunInput",
		zod: claimWorkRunInput,
		twin: twin.claimWorkRunInput,
		input: objectOr(() =>
			random() < 0.4
				? {
						requestId: pick(uuids.slice(0, 5)),
						claimId: pick(uuids.slice(0, 5)),
						...(random() < 0.5 ? { previousAttemptId: pick(uuids.slice(0, 5)) } : {}),
					}
				: {
						requestId: maybe(uuid),
						claimId: maybe(uuid),
						previousAttemptId: maybe(uuid),
						executor: maybe(() => pick(["local-runner", "cloud", "bogus"])),
						...extra(),
					},
		),
	},
	{
		name: "reportWorkRunInput",
		zod: reportWorkRunInput,
		twin: twin.reportWorkRunInput,
		input: objectOr(() =>
			random() < 0.4
				? {
						attemptId: pick(uuids.slice(0, 4)),
						sequence: pick([1, 2, 99]),
						state: pick(RUN_STATES),
					}
				: {
						attemptId: maybe(uuid),
						sequence: maybe(() => pick(integers)),
						state: maybe(() => pick([...RUN_STATES, "bogus"])),
						progress: maybe(() => pick(["half", "x".repeat(200), "x".repeat(201), "\ud800", 1])),
						waitReason: maybe(() => pick([...RUN_WAIT_REASONS, "bogus"])),
						waitDetail: maybe(() => pick(["ci", "😀".repeat(200), "😀".repeat(201)])),
						url: maybe(reportUrl),
						...extra(),
					},
		),
	},
	{
		name: "sourceEvent",
		zod: sourceEventSchema,
		twin: twin.sourceEvent,
		input: objectOr(() => sourceEventInput()),
	},
	{
		name: "feedbackEvent",
		zod: feedbackEventSchema,
		twin: twin.feedbackEvent,
		input: objectOr(() => feedbackInput()),
	},
	{
		name: "sourceRestore",
		zod: sourceRestoreSchema,
		twin: twin.sourceRestore,
		input: objectOr(() => ({
			exportedAt: random() < 0.8 ? pick(times.slice(0, 2)) : maybe(() => pick(times)),
			source: random() < 0.8 ? inputOf("exportedSource")() : maybe(() => pick(scalars)),
			signals:
				random() < 0.1
					? pick(scalars)
					: Array.from({ length: Math.floor(random() * 3) }, () => inputOf("restoredSignal")()),
			...extra(),
		})),
	},
	{
		name: "auditPageRequest",
		zod: auditPageRequest,
		twin: twin.auditPageRequest,
		input: objectOr(() => ({ before: maybe(() => pick(integers)), ...extra() })),
	},
	{
		name: "gatewayAuditEvent",
		zod: gatewayAuditEvent,
		twin: twin.gatewayAuditEvent,
		input: objectOr(() =>
			random() < 0.45
				? {
						actorId: random() < 0.3 ? null : pick(ids),
						action: pick(GATEWAY_AUDIT_ACTIONS),
						target: {
							type: pick(AUDIT_TARGET_TYPES),
							id: random() < 0.3 ? null : pick(ids),
							label: random() < 0.3 ? null : pick(["", "ada@example.com", "😀".repeat(320)]),
						},
						...(random() < 0.6 ? { detail: random() < 0.5 ? {} : auditDetail() } : {}),
						...extra(),
					}
				: auditAny(),
		),
	},
);
const uuids = [
	"123e4567-e89b-42d3-a456-426614174000",
	"123E4567-E89B-42D3-A456-426614174000",
	"00000000-0000-0000-0000-000000000000",
	"ffffffff-ffff-ffff-ffff-ffffffffffff",
	"FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF",
	"123e4567-e89b-92d3-a456-426614174000",
	"123e4567-e89b-42d3-c456-426614174000",
	"123e4567e89b42d3a456426614174000",
	"",
	1,
];
const uuid = () => pick(uuids);
const runIssue = () =>
	pick(["ENG-1", "A-99", "ENG-0", "eng-1", "E1-2", `${"A".repeat(60)}-123`, "", 1]);
const urls = [
	"https://example.com/",
	"http://example.com/a b",
	"  https://example.com/path  ",
	"HTTPS://Example.COM/x?y=1#z",
	"ftp://example.com/",
	"mailto:a@example.com",
	"https://user:pw@example.com/",
	"https://user@example.com/",
	"https://example.com/@me",
	"not a url",
	"",
	`https://example.com/${"p".repeat(2030)}`,
	`https://example.com/${"p".repeat(2040)}`,
	`https://example.com/${"p".repeat(1000)}`,
	`https://example.com/${"é".repeat(400)}`,
	`https://example.com/${"😀".repeat(150)}`,
	1,
];
const reportUrl = () => pick(urls);
const webhook = () => ({
	url: maybe(reportUrl),
	events: maybe(() =>
		random() < 0.1
			? pick(scalars)
			: list(() => pick([...WEBHOOK_EVENTS, "bogus"]), WEBHOOK_EVENTS.length),
	),
	teamId: maybe(() => (random() < 0.3 ? null : id())),
	agentId: maybe(() => (random() < 0.3 ? null : id())),
	active: maybe(() => pick([true, false, "yes"])),
	...extra(),
});
const registerAny = () => ({
	issue: maybe(runIssue),
	repository: maybe(() => pick(["acme/site", " Acme/Site ", "bad repo", "a/..", 1])),
	sourceId: maybe(id),
	executor: maybe(() => pick(["local-runner", "cloud", "bogus", undefined])),
	...extra(),
});
const times = [
	"2026-10-30T10:00:00Z",
	"2026-10-30T10:00:00.123+03:00",
	"2026-10-30T10:00:00.1234Z",
	"2026-02-30T12:00:00Z",
	"1969-12-31T23:59:59Z",
	"2026-10-30T10:00Z",
	"2026-10-30",
	12,
];
const eventText = () =>
	pick([
		"x",
		"",
		"  pad  ",
		"line\nbreak",
		"\u0000",
		"\ud800",
		"😀".repeat(64),
		"😀".repeat(65),
		1,
	]);
const sourceEventInput = () => {
	const run = random() < 0.5;
	if (random() < 0.4)
		return run
			? {
					key: "build",
					kind: "run",
					state: pick(["running", "passed"]),
					title: pick(["Fix ENG-12", " two\nlines ", "x".repeat(512)]),
					sentAt: pick(times.slice(0, 2)),
					...(random() < 0.5
						? { issue: "ENG-12", progress: "3 of 5", executor: "local-runner" }
						: {}),
					...(random() < 0.3 ? { startedAt: pick(times.slice(0, 2)), agent: "Codex" } : {}),
				}
			: {
					key: "incident",
					state: pick(["open", "cleared"]),
					severity: pick(["high", "low"]),
					title: pick(["Queue is full", "\u200bTitle"]),
					sentAt: pick(times.slice(0, 2)),
					...(random() < 0.4 ? { body: "notes", url: "https://example.com/a" } : {}),
				};
	return {
		key: maybe(eventText),
		kind: maybe(() => pick(["alert", "run", "bogus"])),
		state: maybe(() => pick(["open", "running", "passed", "dismissed", "bogus"])),
		sentAt: maybe(() => pick(times)),
		severity: maybe(() => pick(["high", "unknown", "warn"])),
		title: maybe(() => pick(["T", "", "\u0000", "x".repeat(513), " \n ", 1])),
		type: maybe(eventText),
		subject: maybe(eventText),
		body: maybe(() => pick(["b", "x".repeat(4001)])),
		url: maybe(() =>
			pick(["https://example.com/", "javascript:alert(1)", "https://u:p@example.com/"]),
		),
		issue: maybe(eventText),
		progress: maybe(eventText),
		startedAt: maybe(() => pick(times)),
		endedAt: maybe(() => pick(times)),
		executor: maybe(() => pick(["local-runner", "laptop"])),
		agent: maybe(eventText),
		waitReason: maybe(() => pick(["retry", "bored"])),
		waitDetail: maybe(eventText),
		...extra(),
	};
};
const feedbackInput = () =>
	random() < 0.4
		? {
				kind: "feedback",
				generation: "g1",
				deliveryId: "d1",
				sentAt: pick(times.slice(0, 2)),
				...(random() < 0.6 ? { choice: pick(["yes", " padded "]) } : { rating: pick([1, 5]) }),
				...(random() < 0.3 ? { route: pick(["/a/b", "home", "/x?y"]), product: " p " } : {}),
			}
		: {
				kind: maybe(() => pick(["feedback", "other"])),
				generation: maybe(eventText),
				deliveryId: maybe(eventText),
				sentAt: maybe(() => pick(times)),
				choice: maybe(eventText),
				rating: maybe(() => pick([0, 1, 3, 5, 6, 2.5, 2 ** 60, "3"])),
				note: maybe(() => pick(["n", "x".repeat(2001)])),
				product: maybe(eventText),
				version: maybe(eventText),
				route: maybe(() => pick(["/ok", "has space", "q?x", "", "x".repeat(81)])),
				plan: maybe(eventText),
				...extra(),
			};
/** Any event, mostly malformed, for the refusing side. */
function auditAny() {
	return {
		actorId: maybe(() => (random() < 0.3 ? null : id())),
		action: maybe(() => pick([...GATEWAY_AUDIT_ACTIONS, "bogus", 1])),
		target: maybe(() =>
			random() < 0.1
				? pick(scalars)
				: {
						type: maybe(() => pick([...AUDIT_TARGET_TYPES, "bogus"])),
						id: maybe(() => (random() < 0.3 ? null : id())),
						label: maybe(() => (random() < 0.3 ? null : auditText())),
						...extra(),
					},
		),
		detail: maybe(auditDetail),
		...extra(),
	};
}

// Keep all 20,000 seeded inputs per pair. Run them in smaller batches so a busy
// Windows runner can check the most deeply nested inputs within the normal test limit.
const BATCH_SIZE = 5_000;

describe("Valibot twins answer as the Zod schemas do", () => {
	for (const pair of pairs) {
		it.each([1, 2, 3, 4])(
			`${pair.name}: the same decision, output and own messages on ${BATCH_SIZE} inputs (batch %i)`,
			() => {
				let accepted = 0;
				let refused = 0;
				for (let run = 0; run < BATCH_SIZE; run++) {
					const input = pair.input();
					const old = pair.zod.safeParse(input);
					const next = v.safeParse(pair.twin, input);
					// Avoid building assertion chains and formatting large inputs on every matching value.
					const label = () => `${pair.name} ${JSON.stringify(input)}`;
					if (next.success !== old.success) expect(next.success, label()).toBe(old.success);
					if (old.success && next.success) {
						accepted++;
						if (!Object.is(next.output, old.data))
							expect(next.output, label()).toStrictEqual(old.data);
					} else if (!old.success && !next.success) {
						refused++;
						const ours = old.error.issues
							.map((issue) => issue.message)
							.filter((m) => OUR_MESSAGES.includes(m));
						const kept = next.issues.map((issue) => issue.message);
						for (const message of ours) {
							if (!kept.includes(message)) expect(kept, label()).toContain(message);
						}
					}
				}
				// Both sides must be exercised, or the comparison proves nothing.
				expect(accepted, "accepted inputs").toBeGreaterThan(BATCH_SIZE / 20);
				expect(refused, "refused inputs").toBeGreaterThan(BATCH_SIZE / 20);
			},
		);
	}

	it("takes a question or review request that names nobody only with requires_reply: false (#615)", () => {
		for (const type of ["question", "review-request"]) {
			for (const requires_reply of [true, false, undefined]) {
				const input = {
					type,
					waiting_on: [],
					...(requires_reply === undefined ? {} : { requires_reply }),
				};
				const zodAnswer = commentRouting.safeParse(input);
				const twinAnswer = v.safeParse(twin.commentRouting, input);
				expect(twinAnswer.success, `${type} requires_reply ${requires_reply}`).toBe(
					zodAnswer.success,
				);
				if (zodAnswer.success && twinAnswer.success)
					expect(twinAnswer.output).toStrictEqual(zodAnswer.data);
			}
		}
		// The named cases: nobody, both types.
		expect(commentRouting.safeParse({ type: "question", requires_reply: false }).success).toBe(
			true,
		);
		expect(
			v.safeParse(twin.commentRouting, { type: "question", requires_reply: false }).success,
		).toBe(true);
		expect(commentRouting.safeParse({ type: "question" }).success).toBe(false);
		expect(v.safeParse(twin.commentRouting, { type: "question" }).success).toBe(false);
	});

	it("refuses an array where an object belongs, as Zod does", () => {
		for (const pair of pairs.slice(1)) {
			expect(pair.zod.safeParse([]).success, pair.name).toBe(false);
			expect(v.safeParse(pair.twin, []).success, pair.name).toBe(false);
		}
		expect(v.safeParse(twin.issueDisplay, { sort: [] }).success).toBe(false);
	});

	it("keeps and checks the keys `constructor` and `prototype` when the key schema takes them", () => {
		const twinRecord = plainRecord(v.string(), v.string());
		const zodRecord = z.record(z.string(), z.string());
		for (const input of [
			{ prototype: "off" },
			{ constructor: "off", a: "b" },
			{ prototype: 42 },
			{ a: 1, constructor: 2 },
		]) {
			const old = zodRecord.safeParse(input);
			const next = v.safeParse(twinRecord, input);
			expect(next.success, JSON.stringify(input)).toBe(old.success);
			if (old.success) expect(next.output).toStrictEqual(old.data);
			else {
				const at = (issues: readonly { path?: readonly unknown[] }[] = []) =>
					issues.map((i) => i.path?.length);
				expect(at(next.issues)).toEqual(at(old.error.issues));
				expect(formatIssues(next.issues ?? [])).toContain(
					`→ at ${String(old.error.issues[0]?.path[0])}`,
				);
			}
		}
	});

	it("answers as Zod for objects that are not plain, and for keys Valibot's record would skip", () => {
		const nullPrototype = Object.assign(Object.create(null), { assigned: "off" });
		class Settings {
			assigned = "off";
		}
		const inputs: unknown[] = [
			new Date(0),
			new Map([["assigned", "off"]]),
			new Settings(),
			nullPrototype,
			Object.create(null),
			{ prototype: "off" },
			{ constructor: "off" },
			JSON.parse('{"__proto__":"off"}'),
			JSON.parse('{"__proto__":"off","assigned":"off"}'),
			{ [Symbol("kind")]: "off" },
			Object.defineProperty({}, "hidden", { value: "off", enumerable: false }),
			{ assigned: "off", constructor: "off" },
		];
		for (const pair of pairs.slice(1)) {
			for (const input of inputs) {
				const old = pair.zod.safeParse(input);
				const next = v.safeParse(pair.twin, input);
				const label = `${pair.name} ${String(input?.constructor?.name)} ${JSON.stringify(input)}`;
				expect(next.success, label).toBe(old.success);
				if (old.success && next.success) expect(next.output, label).toStrictEqual(old.data);
			}
		}
	});
});

describe("string lengths", () => {
	it("count code points, as Zod does, so an emoji counts once", () => {
		const zod = z.string().min(1).max(64);
		const twin64 = v.pipe(v.string(), twin.minChars(1), twin.maxChars(64));
		for (const text of [
			"😀".repeat(64),
			"😀".repeat(65),
			"👩🏽‍💻".repeat(16),
			"👩🏽‍💻".repeat(17),
			"",
			"x",
		]) {
			expect(v.safeParse(twin64, text).success, JSON.stringify(text)).toBe(
				zod.safeParse(text).success,
			);
		}
		const result = v.safeParse(twin64, "😀".repeat(65));
		expect(!result.success && result.issues[0]?.message).toBe(
			"Invalid length: Expected <=64 but received 65",
		);
	});
});

describe("formatIssues", () => {
	it("keeps the layout of z.prettifyError: shortest paths first, array items in brackets", () => {
		const input = { statuses: ["Bad"], teamIds: [] };
		const result = v.safeParse(twin.issueFilters, input);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(twin.formatIssues(result.issues)).toBe(
			[
				"✖ Invalid length: Expected >=1 but received 0",
				"  → at teamIds",
				`✖ Invalid format: Expected ${/^[a-z][a-z0-9_]{0,31}$/} but received "Bad"`,
				"  → at statuses[0]",
			].join("\n"),
		);
		const zod = issueFilters.safeParse(input);
		expect(
			zod.error &&
				z
					.prettifyError(zod.error)
					.split("\n")
					.filter((line) => line.startsWith("  → at ")),
		).toEqual(["  → at teamIds", "  → at statuses[0]"]);
	});

	it("writes every path as z.prettifyError does, an empty key included", () => {
		const paths: PropertyKey[][] = [
			[""],
			["", "a"],
			["a", ""],
			["", 0, ""],
			[0, "a", "b c", 1],
			["$x", "_y", "é"],
			[Symbol("s"), "a"],
		];
		for (const path of paths) {
			const issue = {
				message: "m",
				path: path.map((key) => ({ key })),
			} as unknown as v.BaseIssue<unknown>;
			const zod = new z.ZodError([{ code: "custom", message: "m", path, input: undefined }]);
			expect(twin.formatIssues([issue]), String(path.map(String))).toBe(z.prettifyError(zod));
		}
	});

	it("writes a key that is not a plain name in quotes, and leaves out the path at the top", () => {
		const record = v.record(v.string(), v.number());
		const result = v.safeParse(record, { "two words": "x" });
		expect(!result.success && twin.formatIssues(result.issues)).toBe(
			'✖ Invalid type: Expected number but received "x"\n  → at ["two words"]',
		);
		const top = v.safeParse(twin.userText, "a\0b");
		expect(!top.success && twin.formatIssues(top.issues)).toBe(`✖ ${MALFORMED_TEXT}`);
	});
});
