import { beforeEach, expect, it, vi } from "vitest";
import { handleFlowsRequest } from "./flows-pilot";

const fixture = vi.hoisted(() => {
	const review = {
		approval_id: "4a135de0-f72c-4820-ae17-11cc266f3edd",
		release_key: "fixture-release",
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
		{ workspaceId: "workspace-a", issueId: "issue-a", releaseKey: "fixture-release" },
		{ workspaceId: "workspace-b", issueId: "issue-b", releaseKey: "second-release" },
	]),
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
		api: { getSession: () => ({ session: { id: fixture.session }, user: { id: fixture.user } }) },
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
vi.mock("./workspaces", () => ({
	findMembership: async () => ({
		workspaceId: fixture.workspaceId,
		profile: { id: fixture.user, role: fixture.role },
	}),
	workspaceStub: () => ({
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
		{ workspaceId: "workspace-a", issueId: "issue-a", releaseKey: "fixture-release" },
		{ workspaceId: "workspace-b", issueId: "issue-b", releaseKey: "fixture-release" },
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
		release_key: "fixture-release",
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
