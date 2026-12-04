import { beforeEach, expect, it, vi } from "vitest";
import { handleFlowsRequest, isFlowsRequest } from "./flows-pilot";

const releaseKeys = vi.hoisted(() => ({
	first: "release:gateweave-fixture/mmo-71@v1.2.3-rc1:linkedin",
	second: "release:gateweave-fixture/mmo-71@v1.2.4:linkedin",
}));
const fixture = vi.hoisted(() => {
	const review = {
		approval_id: "4a135de0-f72c-4820-ae17-11cc266f3edd",
		release_key: releaseKeys.first,
		destination: { channel: "linkedin", account: "Exact account" },
		text: "Exact draft",
		source_evidence: "Exact evidence",
		media_digest: "sha256:exact",
		policy_revision: "policy-7",
		revision: "a".repeat(64),
		expires_at: Date.now() + 600000,
		outcome: "pending",
		consumed: false,
	};
	return {
		review,
		role: "owner",
		session: "session-a",
		member: true,
		source: null as null | { sourceId: string; keyId: string; workspaceId: string; slug: string },
		sourceEvent: vi.fn<(...args: unknown[]) => Promise<{ status: number; retryAfter?: number }>>(),
		timeline: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
		user: "user-a",
		workspaceId: "workspace-a",
		issue: { id: "issue-a", teamId: "team-a", number: 1, archivedAt: null, intake: false },
		excluded: false,
		row: null as null | { id: string; identifier: string; value: string; expiresAt: Date },
		calls: [] as { url: string; body: Record<string, string> }[],
		loss: false,
	};
});
const env = vi.hoisted(() => ({
	GATEWEAVE_ENVIRONMENT: "staging",
	TRACK_DEMO: undefined as string | undefined,
	TRACK_FLOWS_PILOT: JSON.stringify([
		{ workspaceId: "workspace-a", issueId: "issue-a", releaseKey: releaseKeys.first },
		{ workspaceId: "workspace-b", issueId: "issue-b", releaseKey: releaseKeys.second },
	]),
	TRACK_FLOWS_TIMELINE_SOURCES: undefined as string | undefined,
	TRACK_FLOWS_GROWTH_CLIENT_ID: "public-client",
	GROWTH_FLOWS_REVIEW: {
		fetch: async (url: string, init: RequestInit) => {
			const body = JSON.parse(String(init.body)) as Record<string, string>;
			fixture.calls.push({ url, body });
			if (url.endsWith("/review")) return Response.json(fixture.review);
			if (fixture.loss) {
				fixture.review.outcome = "approved";
				fixture.review.consumed = true;
				throw new Error("lost response");
			}
			fixture.review.outcome = body.decision === "approve" ? "approved" : "rejected";
			fixture.review.consumed = true;
			return Response.json({ status: fixture.review.outcome });
		},
	},
}));
vi.mock("cloudflare:workers", () => ({ env }));
vi.mock("./auth", () => ({
	getAuth: () => ({
		api: {
			getSession: () =>
				fixture.session ? { session: { id: fixture.session }, user: { id: fixture.user } } : null,
		},
	}),
	db: {
		select: () => ({ from: () => ({ where: () => ({ get: async () => fixture.row }) }) }),
		insert: () => ({
			values: (row: typeof fixture.row) => ({
				run: async () => {
					fixture.row = row;
				},
			}),
		}),
		delete: () => ({
			where: () => ({
				returning: () => ({
					get: async () => {
						const row = fixture.row;
						fixture.row = null;
						return row;
					},
				}),
			}),
		}),
	},
}));
vi.mock("./source-keys", () => ({
	findSourceByKey: async (_db: unknown, key: string | null) => (key ? fixture.source : null),
}));
vi.mock("./rate-limit", () => ({
	limitBadSourceKeys: async () => ({ allowed: true }),
}));
vi.mock("./workspaces", () => ({
	findMembership: async () =>
		fixture.member
			? {
					workspaceId: fixture.workspaceId,
					profile: { id: fixture.user, role: fixture.role },
				}
			: null,
	workspaceStub: () => ({
		flowsSourceEvent: fixture.sourceEvent,
		flowsTimeline: fixture.timeline,
		flowsReviewIssue: async () =>
			fixture.excluded || fixture.issue.intake || fixture.issue.archivedAt !== null
				? null
				: fixture.issue,
		directory: async () => ({ teams: [{ id: "team-a", key: "REL" }] }),
	}),
}));
function post(path: string, body: unknown) {
	return new Request(`https://track-staging.gateweave.com/api/flows-pilot/${path}`, {
		method: "POST",
		headers: { origin: "https://track-staging.gateweave.com", "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}
const target = { workspace: "pilot", issueId: "issue-a" };
const desired = {
	...target,
	approvalId: fixture.review.approval_id,
	revision: fixture.review.revision,
	decision: "approve",
};
beforeEach(() => {
	env.GATEWEAVE_ENVIRONMENT = "staging";
	env.TRACK_DEMO = undefined;
	env.TRACK_FLOWS_TIMELINE_SOURCES = undefined;
	fixture.member = true;
	fixture.source = null;
	fixture.sourceEvent.mockReset().mockResolvedValue({ status: 200 });
	fixture.timeline.mockReset().mockResolvedValue({ linked: true, earlier: false, transitions: [] });
	fixture.role = "owner";
	fixture.session = "session-a";
	fixture.workspaceId = "workspace-a";
	fixture.issue = { id: "issue-a", teamId: "team-a", number: 1, archivedAt: null, intake: false };
	fixture.excluded = false;
	fixture.row = null;
	fixture.calls.length = 0;
	fixture.loss = false;
	fixture.review.outcome = "pending";
	fixture.review.consumed = false;
});
it("stays inert outside staging and rejects duplicate pilot mappings", async () => {
	env.GATEWEAVE_ENVIRONMENT = "cloud";
	expect((await handleFlowsRequest(post("review", target))).status).toBe(404);
	env.GATEWEAVE_ENVIRONMENT = "staging";
	env.TRACK_DEMO = "1";
	expect((await handleFlowsRequest(post("review", target))).status).toBe(404);
	env.TRACK_DEMO = undefined;
	const original = env.TRACK_FLOWS_PILOT;
	env.TRACK_FLOWS_PILOT = JSON.stringify([
		{ workspaceId: "workspace-a", issueId: "issue-a", releaseKey: releaseKeys.first },
		{ workspaceId: "workspace-b", issueId: "issue-b", releaseKey: releaseKeys.first },
	]);
	expect((await handleFlowsRequest(post("review", target))).status).toBe(404);
	env.TRACK_FLOWS_PILOT = original;
	expect(fixture.calls).toHaveLength(0);
});
it("does not accept an agent bearer key", async () => {
	const request = post("review", target);
	request.headers.set("authorization", "Bearer agent-key");
	expect((await handleFlowsRequest(request)).status).toBe(403);
	expect(fixture.calls).toHaveLength(0);
});
it("gates the configured issue and current admin before starting", async () => {
	fixture.role = "member";
	expect((await handleFlowsRequest(post("start", desired))).status).toBe(403);
	fixture.role = "owner";
	fixture.workspaceId = "workspace-b";
	expect((await handleFlowsRequest(post("start", desired))).status).toBe(404);
	fixture.workspaceId = "workspace-a";
	fixture.issue.intake = true;
	expect((await handleFlowsRequest(post("start", desired))).status).toBe(404);
	expect(fixture.calls).toHaveLength(0);
});
it("never sends an accepted protected intake issue to Growth", async () => {
	fixture.excluded = true;
	fixture.issue.intake = false;
	expect((await handleFlowsRequest(post("review", target))).status).toBe(404);
	expect((await handleFlowsRequest(post("start", desired))).status).toBe(404);
	expect(fixture.calls).toHaveLength(0);
	fixture.excluded = false;
	const started = await handleFlowsRequest(post("start", desired));
	const state = new URL(((await started.json()) as { url: string }).url).searchParams.get("state");
	fixture.excluded = true;
	expect(
		(
			await handleFlowsRequest(
				new Request(
					`https://track-staging.gateweave.com/api/flows-pilot/callback?state=${state}&code=code`,
				),
			)
		).status,
	).toBe(404);
	expect(fixture.calls.filter((call) => call.url.endsWith("/decide"))).toHaveLength(0);
});
it("rejects stale revision and malformed Growth facts", async () => {
	expect(
		(await handleFlowsRequest(post("start", { ...desired, revision: "b".repeat(64) }))).status,
	).toBe(409);
	fixture.review.destination.channel = "other" as "linkedin";
	expect((await handleFlowsRequest(post("review", target))).status).toBe(503);
	fixture.review.destination.channel = "linkedin";
});
it("dispatches exactly once after the same Track session returns with consent", async () => {
	const started = await handleFlowsRequest(post("start", desired));
	const auth = new URL(((await started.json()) as { url: string }).url);
	expect(auth.origin).toBe("https://growth-staging.gateweave.com");
	expect(auth.searchParams.get("scope")).toBe("track:flows:decide");
	const state = auth.searchParams.get("state");
	const callback = `https://track-staging.gateweave.com/api/flows-pilot/callback?state=${state}&code=one-time-code`;
	fixture.session = "session-b";
	expect((await handleFlowsRequest(new Request(callback))).status).toBe(403);
	fixture.session = "session-a";
	const result = await handleFlowsRequest(new Request(callback));
	expect(result.status).toBe(303);
	expect(result.headers.get("location")).toContain("flows=approved");
	expect(fixture.calls[1]?.body).toMatchObject({
		release_key: releaseKeys.first,
		approval_id: desired.approvalId,
		revision: desired.revision,
		decision: "approve",
		code: "one-time-code",
	});
	expect(fixture.calls[1]?.body.code_verifier).toBeTruthy();
	expect((await handleFlowsRequest(new Request(callback))).status).toBe(409);
	expect(fixture.calls).toHaveLength(2);
});
it("consent denial consumes state without dispatch", async () => {
	const started = await handleFlowsRequest(post("start", desired));
	const state = new URL(((await started.json()) as { url: string }).url).searchParams.get("state");
	const result = await handleFlowsRequest(
		new Request(
			`https://track-staging.gateweave.com/api/flows-pilot/callback?state=${state}&error=access_denied`,
		),
	);
	expect(result.headers.get("location")).toContain("flows=denied");
	expect(fixture.calls).toHaveLength(1);
});
it("rejects malformed callback parameters without consuming a pending decision", async () => {
	const started = await handleFlowsRequest(post("start", desired));
	const state = new URL(((await started.json()) as { url: string }).url).searchParams.get("state");
	const base = `https://track-staging.gateweave.com/api/flows-pilot/callback?state=${state}`;
	for (const suffix of [
		`&state=${state}&code=valid`,
		"&code=valid&code=other",
		"&code=valid&error=access_denied",
		"&code=valid&error=",
		"&error=access_denied&error=other",
		"&code=valid&iss=",
		"&code=valid&iss=https://wrong.example",
		"&code=valid&iss=https://growth-staging.gateweave.com&iss=https://growth-staging.gateweave.com",
		"&code=",
		`&code=${"x".repeat(1025)}`,
	]) {
		expect((await handleFlowsRequest(new Request(base + suffix))).status).toBe(400);
	}
	expect(fixture.row).not.toBeNull();
	expect(fixture.calls).toHaveLength(1);
	const valid = await handleFlowsRequest(
		new Request(`${base}&code=${"x".repeat(1024)}&iss=https://growth-staging.gateweave.com`),
	);
	expect(valid.status).toBe(303);
	expect(fixture.calls.filter((call) => call.url.endsWith("/decide"))).toHaveLength(1);
});
it("refuses a callback after admin rights or exact issue access changes", async () => {
	const started = await handleFlowsRequest(post("start", desired));
	const state = new URL(((await started.json()) as { url: string }).url).searchParams.get("state");
	const callback = new Request(
		`https://track-staging.gateweave.com/api/flows-pilot/callback?state=${state}&code=code`,
	);
	fixture.role = "member";
	expect((await handleFlowsRequest(callback)).status).toBe(403);
	fixture.role = "owner";
	fixture.issue.intake = true;
	expect((await handleFlowsRequest(new Request(callback.url))).status).toBe(404);
	expect(fixture.calls.filter((call) => call.url.endsWith("/decide"))).toHaveLength(0);
});
it("lost decision response stays uncertain and the next read sees approved", async () => {
	const started = await handleFlowsRequest(post("start", desired));
	const state = new URL(((await started.json()) as { url: string }).url).searchParams.get("state");
	fixture.loss = true;
	const result = await handleFlowsRequest(
		new Request(
			`https://track-staging.gateweave.com/api/flows-pilot/callback?state=${state}&code=code`,
		),
	);
	expect(result.headers.get("location")).toContain("flows=uncertain");
	const read = await handleFlowsRequest(post("review", target));
	const visible = (await read.json()) as { review: { outcome: string; release_key?: string } };
	expect(visible.review.outcome).toBe("approved");
	expect(visible.review.release_key).toBeUndefined();
	expect(fixture.calls.filter((call) => call.url.endsWith("/decide"))).toHaveLength(1);
});

const sourceBindings = [
	{ releaseKey: releaseKeys.first, agentsSourceId: "agents-a", growthSourceId: "growth-a" },
	{ releaseKey: releaseKeys.second, agentsSourceId: "agents-b", growthSourceId: "growth-b" },
];
const sourceKey = `Bearer gws_${"a".repeat(43)}`;
const syntheticEvent = { kind: "release_link", releaseKey: releaseKeys.first };

function delivery(
	body: unknown,
	authorization = sourceKey,
	origin = "https://track-staging.gateweave.com",
) {
	return new Request(`${origin}/api/flows-pilot/ingest`, {
		method: "POST",
		headers: { authorization, "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

it("recognizes the timeline routes, disables them by default and keeps legacy review with invalid source config", async () => {
	expect(isFlowsRequest(new URL(delivery(syntheticEvent).url))).toBe(true);
	expect(isFlowsRequest(new URL(post("timeline", target).url))).toBe(true);
	for (const config of [
		undefined,
		"invalid-json",
		JSON.stringify([{ ...sourceBindings[0], growthSourceId: "agents-a" }]),
		JSON.stringify([{ ...sourceBindings[0], releaseKey: "not-mapped" }]),
		JSON.stringify([sourceBindings[0], sourceBindings[0]]),
	]) {
		env.TRACK_FLOWS_TIMELINE_SOURCES = config;
		expect((await handleFlowsRequest(delivery(syntheticEvent))).status).toBe(404);
		expect((await handleFlowsRequest(post("timeline", target))).status).toBe(404);
		expect((await handleFlowsRequest(post("review", target))).status).toBe(200);
	}
	expect(fixture.sourceEvent).not.toHaveBeenCalled();
	expect(fixture.timeline).not.toHaveBeenCalled();
});

it("serves the timeline only at the exact staging origin outside demo or production", async () => {
	env.TRACK_FLOWS_TIMELINE_SOURCES = JSON.stringify(sourceBindings);
	for (const [environment, demo] of [
		["cloud", undefined],
		["staging", "1"],
	]) {
		env.GATEWEAVE_ENVIRONMENT = environment ?? "staging";
		env.TRACK_DEMO = demo;
		expect((await handleFlowsRequest(delivery(syntheticEvent))).status).toBe(404);
		expect((await handleFlowsRequest(post("timeline", target))).status).toBe(404);
	}
	env.GATEWEAVE_ENVIRONMENT = "staging";
	env.TRACK_DEMO = undefined;
	for (const origin of [
		"http://track-staging.gateweave.com",
		"https://track-staging.gateweave.com:8443",
		"https://track-staging.gateweave.com.example.test",
	])
		expect((await handleFlowsRequest(delivery(syntheticEvent, sourceKey, origin))).status).toBe(
			404,
		);
	expect(fixture.sourceEvent).not.toHaveBeenCalled();
	expect(fixture.timeline).not.toHaveBeenCalled();
});

it("dispatches only a recognized workspace/source tuple and never uses a session or Growth binding", async () => {
	env.TRACK_FLOWS_TIMELINE_SOURCES = JSON.stringify(sourceBindings);
	fixture.session = "";
	fixture.source = {
		workspaceId: "workspace-a",
		sourceId: "agents-a",
		keyId: "lookup-key",
		slug: "pilot",
	};
	expect((await handleFlowsRequest(delivery(syntheticEvent, ""))).status).toBe(404);
	fixture.source.workspaceId = "workspace-b";
	expect((await handleFlowsRequest(delivery(syntheticEvent))).status).toBe(404);
	fixture.source.workspaceId = "workspace-a";
	fixture.source.sourceId = "unbound-source";
	expect((await handleFlowsRequest(delivery(syntheticEvent))).status).toBe(404);
	expect(fixture.sourceEvent).not.toHaveBeenCalled();
	fixture.source.sourceId = "agents-a";
	const payload = { ...syntheticEvent, workspaceId: "workspace-b", issueId: "issue-b" };
	expect((await handleFlowsRequest(delivery(payload))).status).toBe(200);
	expect(fixture.sourceEvent).toHaveBeenLastCalledWith(
		"agents-a",
		"lookup-key",
		{ ...sourceBindings[0], issueId: "issue-a" },
		JSON.stringify(payload),
	);
	fixture.source.sourceId = "growth-a";
	fixture.sourceEvent.mockResolvedValue({ status: 409 });
	expect((await handleFlowsRequest(delivery(syntheticEvent))).status).toBe(409);
	expect(fixture.sourceEvent).toHaveBeenLastCalledWith(
		"growth-a",
		"lookup-key",
		{ ...sourceBindings[0], issueId: "issue-a" },
		JSON.stringify(syntheticEvent),
	);
	fixture.sourceEvent.mockResolvedValue({ status: 400 });
	expect((await handleFlowsRequest(delivery("x".repeat(2049)))).status).toBe(400);
	expect(fixture.sourceEvent).toHaveBeenLastCalledWith(
		"growth-a",
		"lookup-key",
		{ ...sourceBindings[0], issueId: "issue-a" },
		null,
	);
	expect(fixture.calls).toHaveLength(0);
});

it("projects only a live mapped issue to a same-origin member without querying Growth", async () => {
	env.TRACK_FLOWS_TIMELINE_SOURCES = JSON.stringify(sourceBindings);
	const req = () => post("timeline", target);
	const crossOrigin = req();
	crossOrigin.headers.set("origin", "https://another.example.test");
	expect((await handleFlowsRequest(crossOrigin)).status).toBe(403);
	const bearer = req();
	bearer.headers.set("authorization", sourceKey);
	expect((await handleFlowsRequest(bearer)).status).toBe(403);
	fixture.session = "";
	expect((await handleFlowsRequest(req())).status).toBe(401);
	fixture.session = "current-session";
	fixture.member = false;
	expect((await handleFlowsRequest(req())).status).toBe(404);
	fixture.member = true;
	fixture.workspaceId = "workspace-b";
	expect((await handleFlowsRequest(req())).status).toBe(404);
	fixture.workspaceId = "workspace-a";
	expect(
		(await handleFlowsRequest(post("timeline", { ...target, issueId: "issue-b" }))).status,
	).toBe(404);
	fixture.excluded = true;
	expect((await handleFlowsRequest(req())).status).toBe(404);
	expect(fixture.timeline).not.toHaveBeenCalled();
	fixture.excluded = false;
	fixture.role = "member";
	const projection = {
		linked: true,
		earlier: false,
		transitions: [{ sequence: 1, state: "waiting" }],
	};
	fixture.timeline.mockResolvedValue(projection);
	const response = await handleFlowsRequest(req());
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect(await response.json()).toEqual(projection);
	expect(fixture.timeline).toHaveBeenCalledWith(fixture.user, "issue-a", releaseKeys.first);
	expect(fixture.calls).toHaveLength(0);
});
