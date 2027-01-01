import { env } from "cloudflare:workers";
import { createHash, randomBytes } from "node:crypto";
import { isAdminRole } from "@gateweave/track-protocol";
import {
	FLOWS_BODY_LIMIT,
	type FlowsTarget,
	flowsSourceBinding,
} from "@gateweave/track-sync-server/flows-contract";
import { and, eq, gt } from "drizzle-orm";
import * as v from "valibot";
import { z } from "zod";
import { rejectArrays } from "#/lib/server-input";
import { db, getAuth } from "./auth";
import { readText } from "./body";
import { schema } from "./db";
import { eventSource, refuseSourceKey } from "./events";
import { findMembership, workspaceStub } from "./workspaces";

const TRACK = "https://track-staging.gateweave.com";
const GROWTH = "https://growth-staging.gateweave.com";
const CALLBACK = `${TRACK}/api/flows-pilot/callback`;
const PREFIX = "track-flows:";
const approvalId = v.pipe(
	v.string(),
	v.regex(
		/^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/,
	),
);
const hex = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/));
const pilot = v.pipe(
	v.array(
		rejectArrays(
			v.strictObject({
				workspaceId: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(100)),
				issueId: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)),
				releaseKey: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(200)),
			}),
		),
	),
	v.minLength(1),
	v.maxLength(32),
);
const review = rejectArrays(
	v.strictObject({
		approval_id: approvalId,
		release_key: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(200)),
		destination: rejectArrays(
			v.strictObject({
				channel: v.literal("linkedin"),
				account: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(500)),
			}),
		),
		text: v.pipe(v.string(), v.maxCodePoints(20000)),
		source_evidence: v.pipe(v.string(), v.maxCodePoints(10000)),
		media_digest: v.pipe(v.string(), v.maxCodePoints(2000)),
		policy_revision: v.pipe(v.string(), v.maxCodePoints(2000)),
		revision: hex,
		expires_at: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
		outcome: v.picklist(["pending", "approved", "rejected", "expired", "superseded"]),
		consumed: v.boolean(),
	}),
);
const requestBase = v.strictObject({
	workspace: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(100)),
	issueId: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)),
});
export const start = rejectArrays(
	v.strictObject({
		...requestBase.entries,
		approvalId: approvalId,
		revision: hex,
		decision: v.picklist(["approve", "reject"]),
	}),
);
const pending = rejectArrays(
	v.strictObject({
		sessionId: v.string(),
		userId: v.string(),
		workspaceId: v.string(),
		slug: v.string(),
		issueId: v.string(),
		issueKey: v.string(),
		releaseKey: v.string(),
		approvalId: approvalId,
		revision: hex,
		decision: v.picklist(["approve", "reject"]),
		verifier: v.string(),
	}),
);

type Config = v.InferOutput<typeof pilot>[number];
function mappings(): Config[] | null {
	if (!env.TRACK_FLOWS_PILOT || env.TRACK_FLOWS_PILOT.length > 12000) return null;
	try {
		const parsed = v.safeParse(pilot, JSON.parse(env.TRACK_FLOWS_PILOT));
		if (!parsed.success) return null;
		const seen = new Set<string>();
		const releases = new Set<string>();
		for (const item of parsed.output) {
			const key = `${item.workspaceId}\0${item.issueId}`;
			if (seen.has(key) || releases.has(item.releaseKey)) return null;
			seen.add(key);
			releases.add(item.releaseKey);
		}
		return parsed.output;
	} catch {
		return null;
	}
}

function reviewSettings(): { binding: Fetcher; clientId: string } | null {
	const binding = env.GROWTH_FLOWS_REVIEW;
	const clientId = v.safeParse(
		v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(512), v.regex(/^[\x21-\x7e]+$/)),
		env.TRACK_FLOWS_GROWTH_CLIENT_ID,
	);
	return binding && clientId.success ? { binding, clientId: clientId.output } : null;
}

const sourceBindings = z.array(flowsSourceBinding).min(1).max(32);

function timelineTargets(pilotMappings: Config[]): (Config & FlowsTarget)[] | null {
	const raw = env.TRACK_FLOWS_TIMELINE_SOURCES;
	if (!raw || raw.length > 12000) return null;
	try {
		const parsed = sourceBindings.safeParse(JSON.parse(raw));
		if (!parsed.success) return null;
		const sources = new Set<string>();
		const releases = new Set<string>();
		const targets = [];
		for (const binding of parsed.data) {
			const mapping = pilotMappings.find(({ releaseKey }) => releaseKey === binding.releaseKey);
			if (!mapping || releases.has(binding.releaseKey)) return null;
			for (const id of [binding.agentsSourceId, binding.growthSourceId]) {
				const key = `${mapping.workspaceId}\0${id}`;
				if (sources.has(key)) return null;
				sources.add(key);
			}
			releases.add(binding.releaseKey);
			targets.push({ ...mapping, ...binding });
		}
		return targets;
	} catch {
		return null;
	}
}

async function ingest(request: Request, targets: (Config & FlowsTarget)[]) {
	const found = await eventSource(request);
	if (!found) return refuseSourceKey(request);
	const target = targets.find(
		({ workspaceId, agentsSourceId, growthSourceId }) =>
			workspaceId === found.workspaceId &&
			(found.sourceId === agentsSourceId || found.sourceId === growthSourceId),
	);
	if (!target) return refuseSourceKey(request);
	const { issueId, releaseKey, agentsSourceId, growthSourceId } = target;
	const raw = await readText(request, FLOWS_BODY_LIMIT, true);
	const result = await workspaceStub(found).flowsSourceEvent(
		found.sourceId,
		found.keyId,
		{ issueId, releaseKey, agentsSourceId, growthSourceId },
		raw,
	);
	switch (result.status) {
		case 404:
			return refuseSourceKey(request);
		case 429:
		case 503:
			return Response.json(
				{ error: result.status === 429 ? "too_many_requests" : "try_again" },
				{
					status: result.status,
					headers: {
						"cache-control": "no-store",
						"retry-after": result.status === 429 ? String(result.retryAfter) : "60",
					},
				},
			);
		case 400:
			return fail(400, "Invalid event");
		case 409:
			return fail(409, "Release timeline conflict");
		case 200:
			return json({ ok: true });
	}
}
function json(value: unknown, status = 200) {
	return Response.json(value, {
		status,
		headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
	});
}
function fail(status: number, error: string) {
	return json({ error }, status);
}
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");
async function responseText(response: Response, limit: number): Promise<string | null> {
	if (!response.body) return null;
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
}

export function isFlowsRequest(url: URL): boolean {
	return /^\/api\/flows-pilot\/(review|start|callback|ingest|timeline)$/.test(url.pathname);
}

async function accessible(config: Config, slug: string, issueId: string, userId: string) {
	const member = await findMembership(db, slug, userId);
	if (!member || member.workspaceId !== config.workspaceId || issueId !== config.issueId)
		return null;
	const stub = workspaceStub(member);
	const issue = await stub.flowsReviewIssue(issueId);
	if (!issue) return null;
	const { teams } = await stub.directory();
	const team = teams.find((row) => row.id === issue.teamId);
	if (!team) return null;
	return { member, issueKey: `${team.key}-${issue.number}` };
}
async function canonical(binding: Fetcher, releaseKey: string) {
	try {
		const response = await binding.fetch(`${GROWTH}/internal/flows-pilot/review`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ release_key: releaseKey }),
		});
		const raw = await responseText(response, 40000);
		if (!response.ok || raw === null) return null;
		const parsed = v.safeParse(review, JSON.parse(raw));
		return parsed.success && parsed.output.release_key === releaseKey ? parsed.output : null;
	} catch {
		return null;
	}
}
function redirect(issue: v.InferOutput<typeof pending>, outcome: string) {
	const url = new URL(
		`/${encodeURIComponent(issue.slug)}/issue/${encodeURIComponent(issue.issueKey)}`,
		TRACK,
	);
	url.searchParams.set("flows", outcome);
	return new Response(null, {
		status: 303,
		headers: { location: url.href, "cache-control": "no-store", "referrer-policy": "no-referrer" },
	});
}

export async function handleFlowsRequest(request: Request): Promise<Response> {
	const url = new URL(request.url);
	if (url.origin !== TRACK || env.GATEWEAVE_ENVIRONMENT !== "staging" || env.TRACK_DEMO === "1")
		return fail(404, "Not found");
	const pilotMappings = mappings();
	if (!pilotMappings) return fail(404, "Not found");
	const callback = url.pathname.endsWith("/callback");
	const timeline = url.pathname.endsWith("/timeline");
	const delivery = url.pathname.endsWith("/ingest");
	const targets = timeline || delivery ? timelineTargets(pilotMappings) : null;
	const config = timeline || delivery ? null : reviewSettings();
	if (!targets && !config) return fail(404, "Not found");
	if (request.method !== (callback ? "GET" : "POST")) return fail(405, "Method not allowed");
	if (delivery && targets) return ingest(request, targets);
	if (request.headers.has("authorization")) return fail(403, "Session required");
	if (!callback && request.headers.get("origin") !== TRACK)
		return fail(403, "Cross-origin request");
	const session = await getAuth().api.getSession({ headers: request.headers });
	if (!session) return fail(401, "Not signed in");
	if (callback && config) {
		const params = url.searchParams;
		if (["state", "code", "error", "iss"].some((key) => params.getAll(key).length > 1))
			return fail(400, "Invalid callback");
		const state = params.get("state");
		const code = params.get("code");
		const error = params.get("error");
		const issuer = params.get("iss");
		if (
			!state ||
			!/^[A-Za-z0-9_-]{43}$/.test(state) ||
			(issuer !== null && issuer !== GROWTH) ||
			(!(code !== null && code.length > 0 && code.length <= 1024 && error === null) &&
				!(code === null && error === "access_denied"))
		)
			return fail(400, "Invalid callback");
		const id = digest(state);
		const row = await db
			.select()
			.from(schema.verification)
			.where(
				and(
					eq(schema.verification.id, id),
					eq(schema.verification.identifier, PREFIX + id),
					gt(schema.verification.expiresAt, new Date()),
				),
			)
			.get();
		if (!row) return fail(409, "Decision already used or expired");
		let value: v.InferOutput<typeof pending>;
		try {
			value = v.parse(pending, JSON.parse(row.value));
		} catch {
			return fail(409, "Decision unavailable");
		}
		if (value.sessionId !== session.session.id || value.userId !== session.user.id)
			return fail(403, "Wrong session");
		const mapping = pilotMappings.find(
			(item) =>
				item.workspaceId === value.workspaceId &&
				item.issueId === value.issueId &&
				item.releaseKey === value.releaseKey,
		);
		if (!mapping) return fail(404, "Not found");
		const access = await accessible(mapping, value.slug, value.issueId, session.user.id);
		if (!access || access.issueKey !== value.issueKey) return fail(404, "Not found");
		if (!isAdminRole(access.member.profile.role))
			return fail(403, "Only workspace admins can decide");
		const taken = await db
			.delete(schema.verification)
			.where(
				and(
					eq(schema.verification.id, id),
					eq(schema.verification.identifier, PREFIX + id),
					eq(schema.verification.value, row.value),
					gt(schema.verification.expiresAt, new Date()),
				),
			)
			.returning({ id: schema.verification.id })
			.get();
		if (!taken) return fail(409, "Decision already used or expired");
		if (error) return redirect(value, "denied");
		try {
			const response = await config.binding.fetch(`${GROWTH}/internal/flows-pilot/decide`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					release_key: value.releaseKey,
					approval_id: value.approvalId,
					revision: value.revision,
					decision: value.decision,
					code,
					code_verifier: value.verifier,
				}),
			});
			if (response.status === 200) {
				const raw = await responseText(response, 1024);
				const parsed = v.safeParse(
					rejectArrays(v.strictObject({ status: v.picklist(["approved", "rejected"]) })),
					raw && JSON.parse(raw),
				);
				const expected = value.decision === "approve" ? "approved" : "rejected";
				return redirect(
					value,
					parsed.success && parsed.output.status === expected ? expected : "uncertain",
				);
			}
			return redirect(
				value,
				[400, 403].includes(response.status)
					? "denied"
					: [404, 409].includes(response.status)
						? "stale"
						: "uncertain",
			);
		} catch {
			return redirect(value, "uncertain");
		}
	}
	const raw = await readText(request, 2048, true);
	let body: unknown;
	try {
		body = raw === null ? undefined : JSON.parse(raw);
	} catch {
		return fail(400, "Invalid request");
	}
	const action = url.pathname.endsWith("/start")
		? v.safeParse(start, body)
		: v.safeParse(requestBase, body);
	if (!action.success) return fail(400, "Invalid request");
	const input = action.output;
	const member = await findMembership(db, input.workspace, session.user.id);
	if (!member) return fail(404, "Not found");
	const mapping = (targets ?? pilotMappings).find(
		(item) => item.workspaceId === member.workspaceId && item.issueId === input.issueId,
	);
	if (!mapping) return fail(404, "Not found");
	const access = await accessible(mapping, input.workspace, input.issueId, session.user.id);
	if (!access) return fail(404, "Not found");
	if (timeline) {
		const view = await workspaceStub(access.member).flowsTimeline(
			access.member.profile.id,
			mapping.issueId,
			mapping.releaseKey,
		);
		return view ? json(view) : fail(404, "Not found");
	}
	if (!config) return fail(404, "Not found");
	if (url.pathname.endsWith("/start") && !isAdminRole(access.member.profile.role))
		return fail(403, "Only workspace admins can decide");
	const current = await canonical(config.binding, mapping.releaseKey);
	if (!current) return fail(503, "Review unavailable");
	if (url.pathname.endsWith("/review"))
		return json({
			review: Object.fromEntries(Object.entries(current).filter(([key]) => key !== "release_key")),
			canDecide: isAdminRole(access.member.profile.role),
		});
	const desired = v.parse(start, input);
	if (
		current.approval_id !== desired.approvalId ||
		current.revision !== desired.revision ||
		current.outcome !== "pending" ||
		current.consumed ||
		current.expires_at <= Date.now()
	)
		return fail(409, "Review changed; recheck it");
	const fresh = await accessible(mapping, input.workspace, input.issueId, session.user.id);
	if (!fresh || !isAdminRole(fresh.member.profile.role) || fresh.issueKey !== access.issueKey)
		return fail(403, "Permission changed");
	const state = random();
	const verifier = random();
	const id = digest(state);
	const value: v.InferOutput<typeof pending> = {
		sessionId: session.session.id,
		userId: session.user.id,
		workspaceId: mapping.workspaceId,
		slug: input.workspace,
		issueId: mapping.issueId,
		issueKey: access.issueKey,
		releaseKey: mapping.releaseKey,
		approvalId: current.approval_id,
		revision: current.revision,
		decision: desired.decision,
		verifier,
	};
	await db
		.insert(schema.verification)
		.values({
			id,
			identifier: PREFIX + id,
			value: JSON.stringify(value),
			expiresAt: new Date(Date.now() + 600000),
		})
		.run();
	const auth = new URL("/oauth/authorize", GROWTH);
	for (const [key, item] of Object.entries({
		client_id: config.clientId,
		redirect_uri: CALLBACK,
		response_type: "code",
		scope: "track:flows:decide",
		state,
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		code_challenge_method: "S256",
	}))
		auth.searchParams.set(key, item);
	return json({ url: auth.href });
}
