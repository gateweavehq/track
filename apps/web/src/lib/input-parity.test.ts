import {
	GROUP_BYS,
	ISSUE_LAYOUTS,
	ORDER_BYS,
	RUN_EXECUTORS,
	RUN_STATES,
	WORK_RUN_EXECUTORS,
} from "@gateweave/track-protocol";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { z } from "zod";
// The protocol's own Zod schemas as they were, frozen beside its parity test.
import { issueDisplay } from "../../../../packages/protocol/test/zod-reference/display-schema";
import { issueFilters } from "../../../../packages/protocol/test/zod-reference/filters-schema";
import { githubRepository } from "../../../../packages/protocol/test/zod-reference/sources";
import { inboxSearch } from "./inbox";
import { clientIdInput, consentRequestInput } from "./oauth";
import { removeSubscriptionInput, subscriptionInput } from "./push";
import { isPushEndpoint } from "./push-services";
import * as search from "./route-search";
import { runsOverviewSearch } from "./runs-overview";
import { serverInput } from "./server-input";
import { issuePageSearch } from "./views";
import { waitingInput } from "./waiting";
import { approvalSchema } from "./work-runs";

// The web app's own Zod schemas, as they were before the move to Valibot (AGT-391), copied
// word for word. Each new schema must give the same decision and the same output on the same
// inputs, and our own messages word for word. Valibot's default messages may differ.
const was = {
	connectAgentSearch: z.looseObject({}),
	oauthWorkspaceSearch: z.looseObject({}),
	membersSearch: z.object({ invite: z.boolean().optional().catch(undefined) }),
	forgotPasswordSearch: z.object({ email: z.string().optional().catch(undefined) }),
	invitationSearch: z.object({ error: z.string().optional().catch(undefined) }),
	inviteSearch: z.object({
		error: z.string().optional().catch(undefined),
		flow: z.string().max(128).optional().catch(undefined),
	}),
	consentSearch: z.looseObject({
		client_id: z.string().catch(""),
		redirect_uri: z.string().optional().catch(undefined),
	}),
	resetSearch: z.object({
		token: z.string().optional().catch(undefined),
		error: z.string().optional().catch(undefined),
	}),
	loginSearch: z.looseObject({
		redirect: z.string().optional().catch(undefined),
		email: z.string().optional().catch(undefined),
		mode: z.enum(["sign-in", "sign-up"]).optional().catch(undefined),
		error: z.string().optional().catch(undefined),
	}),
	consentRequestInput: z.object({
		clientId: z.string().min(1).max(256),
		oauthQuery: z.string().min(1).max(16_384).nullable(),
	}),
	clientIdInput: z.string().min(1).max(256),
	waitingInput: z.object({ workspace: z.string().min(1) }),
	subscriptionInput: z.object({
		endpoint: z
			.string()
			.max(1024)
			.refine(isPushEndpoint, "This server sends push only to browsers' push services"),
		keys: z.object({
			p256dh: z.string().regex(/^[\w-]{87}$/),
			auth: z.string().regex(/^[\w-]{22}$/),
		}),
	}),
	removeSubscriptionInput: z.object({ endpoint: z.string().max(1024) }),
	issuePageSearch: z.object({
		view: z.enum(ISSUE_LAYOUTS).optional().catch(undefined),
		team: issueFilters.shape.teamIds.catch(undefined),
		status: issueFilters.shape.statuses.catch(undefined),
		priority: issueFilters.shape.priorities.catch(undefined),
		assignee: issueFilters.shape.assigneeIds.catch(undefined),
		project: issueFilters.shape.projectIds.catch(undefined),
		cycle: issueFilters.shape.cycles.catch(undefined),
		labels: issueFilters.shape.labelIds.catch(undefined),
		due: issueFilters.shape.due.catch(undefined),
		group: z.enum(GROUP_BYS).optional().catch(undefined),
		order: z.enum(ORDER_BYS).optional().catch(undefined),
		props: issueDisplay.shape.properties.catch(undefined),
		columns: issueDisplay.shape.columns.catch(undefined),
		// A column and a direction, such as `dueDate.desc`.
		sort: z.string().max(40).optional().catch(undefined),
	}),
	inboxSearch: z.object({
		tab: z.enum(["snoozed", "archived"]).optional().catch(undefined),
	}),
	runsOverviewSearch: z.object({
		executor: z.enum(RUN_EXECUTORS).optional().catch(undefined),
		repository: githubRepository.optional().catch(undefined),
	}),
	workRunApproval: z.object({
		requestId: z.string(),
		repository: z.string(),
		executor: z.enum(WORK_RUN_EXECUTORS),
		sourceId: z.string(),
		activeAttemptId: z.string().nullable(),
		lastAttemptId: z.string().nullable(),
		lastAttemptState: z.enum(RUN_STATES).nullable(),
	}),
};

const OUR_MESSAGES = ["This server sends push only to browsers' push services"];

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
const maybe = (make: () => unknown) => (random() < 0.4 ? undefined : make());

const PUSH = "https://fcm.googleapis.com/fcm/send/abc";
const strings = [
	"",
	"a",
	"sign-in",
	"sign-up",
	"Sign-in",
	"/w/eng/issues",
	"x".repeat(128),
	"x".repeat(129),
	"x".repeat(256),
	"x".repeat(257),
	"x".repeat(1024),
	"q".repeat(16_384),
	"q".repeat(16_385),
	"a".repeat(22),
	`${"a-_b".repeat(5)}cd`,
	"k".repeat(87),
	"k".repeat(86),
	`${"k".repeat(86)}=`,
	PUSH,
	`${PUSH}${"x".repeat(1024 - PUSH.length)}`,
	`${PUSH}${"x".repeat(1025 - PUSH.length)}`,
	"https://example.com/push",
	"http://fcm.googleapis.com/fcm/send/abc",
	"👩🏽‍💻",
	// Zod counts a string's length in code points, Valibot's maxLength in UTF-16 units: astral
	// characters right at each limit, so that the two ways of counting would give different answers.
	"😀".repeat(128),
	"😀".repeat(129),
	`${"😀".repeat(64)}${"x".repeat(64)}`,
	"😀".repeat(256),
	"😀".repeat(257),
	"😀".repeat(16_384),
	"😀".repeat(16_385),
	`${PUSH}${"😀".repeat(1024 - PUSH.length)}`,
	`${PUSH}${"😀".repeat(1025 - PUSH.length)}`,
	"\ud83d",
	"\ud83d".repeat(129),
];
const scalars = [null, undefined, 0, 1, true, false, "true", {}, [], [1]];
const anything = (): unknown => (random() < 0.6 ? pick(strings) : pick(scalars));
const extra = () =>
	random() < 0.3 ? { [pick(["extra", "state", "client_id", "x y"])]: anything() } : {};
const objectOr = (make: () => Record<string, unknown>) => () =>
	random() < 0.05 ? pick(scalars) : { ...make(), ...extra() };
const fields =
	(...keys: string[]) =>
	() =>
		Object.fromEntries(keys.map((key) => [key, maybe(anything)]));

const pairs: { name: keyof typeof was; next: v.GenericSchema; input: () => unknown }[] = [
	{ name: "connectAgentSearch", next: search.connectAgentSearch, input: objectOr(() => ({})) },
	{ name: "oauthWorkspaceSearch", next: search.oauthWorkspaceSearch, input: objectOr(() => ({})) },
	{ name: "membersSearch", next: search.membersSearch, input: objectOr(fields("invite")) },
	{
		name: "forgotPasswordSearch",
		next: search.forgotPasswordSearch,
		input: objectOr(fields("email")),
	},
	{ name: "invitationSearch", next: search.invitationSearch, input: objectOr(fields("error")) },
	{ name: "inviteSearch", next: search.inviteSearch, input: objectOr(fields("error", "flow")) },
	{
		name: "consentSearch",
		next: search.consentSearch,
		input: objectOr(fields("client_id", "redirect_uri")),
	},
	{ name: "resetSearch", next: search.resetSearch, input: objectOr(fields("token", "error")) },
	{
		name: "loginSearch",
		next: search.loginSearch,
		input: objectOr(fields("redirect", "email", "mode", "error")),
	},
	{
		name: "consentRequestInput",
		next: consentRequestInput,
		input: objectOr(fields("clientId", "oauthQuery")),
	},
	{ name: "clientIdInput", next: clientIdInput, input: anything },
	{ name: "waitingInput", next: waitingInput, input: objectOr(fields("workspace")) },
	{
		name: "subscriptionInput",
		next: subscriptionInput,
		// Mostly near-valid subscriptions, so that accepted ones are common enough to compare.
		input: objectOr(() => ({
			endpoint: random() < 0.6 ? pick([PUSH, "https://example.com/push"]) : maybe(anything),
			keys: maybe(() =>
				random() < 0.2
					? anything()
					: {
							p256dh: random() < 0.7 ? "k".repeat(87) : maybe(anything),
							auth: random() < 0.7 ? `${"a-_b".repeat(5)}cd` : maybe(anything),
							...extra(),
						},
			),
		})),
	},
	{
		name: "removeSubscriptionInput",
		next: removeSubscriptionInput,
		input: objectOr(fields("endpoint")),
	},
	{
		name: "issuePageSearch",
		next: issuePageSearch,
		input: objectOr(() => ({
			view: maybe(() => pick([...ISSUE_LAYOUTS, "board", 1])),
			team: maybe(() =>
				random() < 0.6 ? ["team-1", "team-2"] : pick([[], ["x".repeat(65)], "team-1", 1]),
			),
			status: maybe(() => (random() < 0.6 ? ["todo", "in-progress"] : anything())),
			priority: maybe(() => (random() < 0.6 ? ["urgent", "high"] : anything())),
			assignee: maybe(() => (random() < 0.6 ? ["user-1", null] : anything())),
			due: maybe(() => pick(["overdue", "week", "none", "soon", "month", 1])),
			group: maybe(() => pick([...GROUP_BYS, "team", 1])),
			order: maybe(() => pick([...ORDER_BYS, "title", 1])),
			props: maybe(() => (random() < 0.6 ? ["status", "priority"] : anything())),
			columns: maybe(() => (random() < 0.6 ? ["title", "status"] : anything())),
			sort: maybe(() => pick(["dueDate.desc", "title.asc", "x".repeat(41), "😀".repeat(41), 1])),
		})),
	},
	{
		name: "inboxSearch",
		next: inboxSearch,
		input: objectOr(() => ({
			tab: maybe(() => pick(["snoozed", "archived", "inbox", 1, null])),
		})),
	},
	{
		name: "runsOverviewSearch",
		next: runsOverviewSearch,
		input: objectOr(() => ({
			executor: maybe(() => pick([...RUN_EXECUTORS, "bogus", 1])),
			repository: maybe(() =>
				pick([
					"Acme/Site",
					"acme/site",
					"not a repository",
					"a/b/c",
					"",
					7,
					"x".repeat(201) + "/y",
				]),
			),
		})),
	},
	{
		name: "workRunApproval",
		next: approvalSchema,
		input: objectOr(() => ({
			requestId: random() < 0.8 ? "req-1" : anything(),
			repository: random() < 0.8 ? "gateweavehq/track" : anything(),
			executor: random() < 0.8 ? pick([...WORK_RUN_EXECUTORS]) : anything(),
			sourceId: random() < 0.8 ? "source-1" : anything(),
			activeAttemptId: random() < 0.5 ? null : random() < 0.8 ? "attempt-1" : anything(),
			lastAttemptId: random() < 0.5 ? null : random() < 0.8 ? "attempt-1" : anything(),
			lastAttemptState: random() < 0.5 ? null : random() < 0.8 ? pick([...RUN_STATES]) : anything(),
		})),
	},
];

const RUNS = 20_000;

describe("the web app's Valibot schemas answer as its Zod schemas did", () => {
	for (const pair of pairs) {
		it(`${pair.name}: the same decision, output and own messages on ${RUNS} inputs`, () => {
			let accepted = 0;
			let refused = 0;
			for (let run = 0; run < RUNS; run++) {
				const input = pair.input();
				const label = `${pair.name} ${JSON.stringify(input)?.slice(0, 200)}`;
				const old = was[pair.name].safeParse(input);
				const next = v.safeParse(pair.next, input);
				expect(next.success, label).toBe(old.success);
				if (old.success && next.success) {
					accepted++;
					expect(next.output, label).toStrictEqual(old.data);
				} else if (!old.success && !next.success) {
					refused++;
					const ours = old.error.issues
						.map((issue) => issue.message)
						.filter((m) => OUR_MESSAGES.includes(m));
					const kept = next.issues.map((issue) => issue.message);
					for (const message of ours) expect(kept, label).toContain(message);
				}
			}
			// Both sides must be exercised where a schema can refuse, or the comparison proves nothing.
			expect(accepted, "accepted inputs").toBeGreaterThan(RUNS / 20);
			if (!pair.name.endsWith("Search"))
				expect(refused, "refused inputs").toBeGreaterThan(RUNS / 20);
		});
	}

	it("refuses an array where an object belongs, as Zod does", () => {
		for (const pair of pairs) {
			if (pair.name === "clientIdInput") continue;
			expect(was[pair.name].safeParse([]).success, pair.name).toBe(false);
			expect(v.safeParse(pair.next, []).success, pair.name).toBe(false);
		}
		const keys = { endpoint: PUSH, keys: [] };
		expect(was.subscriptionInput.safeParse(keys).success).toBe(false);
		expect(v.safeParse(subscriptionInput, keys).success).toBe(false);
	});

	it("keeps our own message for a push service this server does not send to", () => {
		const input = {
			endpoint: "https://example.com/push",
			keys: { p256dh: "k".repeat(87), auth: "a".repeat(22) },
		};
		const result = v.safeParse(subscriptionInput, input);
		expect(!result.success && result.issues.map((issue) => issue.message)).toEqual([
			"This server sends push only to browsers' push services",
		]);
	});
});

describe("serverInput", () => {
	it("keeps a message we wrote as written", async () => {
		const result = await serverInput(subscriptionInput)["~standard"].validate({
			endpoint: "https://example.com/push",
			keys: { p256dh: "k".repeat(87), auth: "a".repeat(22) },
		});
		expect(result.issues?.map((issue) => issue.message)).toStrictEqual([
			"This server sends push only to browsers' push services",
		]);
	});

	it("passes the parsed value on", async () => {
		const result = await serverInput(waitingInput)["~standard"].validate({
			workspace: "eng",
			x: 1,
		});
		expect(result).toStrictEqual({ value: { workspace: "eng" } });
	});

	it("sends each message and its path, never the refused value", async () => {
		const secret = "s".repeat(21);
		const result = await serverInput(subscriptionInput)["~standard"].validate({
			endpoint: PUSH,
			keys: { p256dh: "k".repeat(87), auth: secret },
		});
		expect(result.issues).toHaveLength(1);
		expect(result.issues?.[0]?.path).toStrictEqual(["keys", "auth"]);
		expect(JSON.stringify(result)).not.toContain(secret);
		expect(result.issues?.[0]?.message).toBe(`Invalid format: Expected ${/^[\w-]{22}$/}`);
	});
});
