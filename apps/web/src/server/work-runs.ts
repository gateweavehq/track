import { env } from "cloudflare:workers";
import { createHash, createHmac } from "node:crypto";
import { claimWorkRunInput, findWorkRunInput, isAdminRole } from "@gateweave/track-protocol";
import {
	findWorkRunEntries,
	maxChars,
	minChars,
	plain,
	reconcileWorkRunEntries,
	registerWorkRunEntries,
	reportWorkRunEntries,
	workRunToken,
} from "@gateweave/track-protocol/valibot";
import * as v from "valibot";
import { db, getAuth } from "./auth";
import { findAgentByKey } from "./auth/agents";
import { readText } from "./body";
import { demoEnabled } from "./demo/mode";
import { findMembership, findMembershipById, workspaceStub } from "./workspaces";

const route = /^\/api\/work-runs\/(register|approval|find|claim|report|reconcile)$/;
// Each as the protocol's input with one field more, and as strict about the others.
const scope = { workspace: v.pipe(v.string(), minChars(1), maxChars(100)) };
const registration = plain(v.strictObject({ ...registerWorkRunEntries, ...scope }));
const reconciliation = plain(v.strictObject({ ...reconcileWorkRunEntries, ...scope }));
const approval = plain(v.strictObject({ ...findWorkRunEntries, ...scope }));
const report = plain(v.strictObject({ ...reportWorkRunEntries, token: workRunToken }));
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function isWorkRunRequest(url: URL): boolean {
	return route.test(url.pathname);
}

function answer(result: { status: number } & ({ error: string } | { value: unknown })) {
	return Response.json("error" in result ? { error: result.error } : result.value, {
		status: result.status,
		headers: {
			"cache-control": "no-store",
			...(result.status === 503 && { "retry-after": "60" }),
		},
	});
}

function error(status: number, message: string) {
	return answer({ status, error: message });
}

export async function handleWorkRunRequest(request: Request): Promise<Response> {
	if (demoEnabled()) return error(404, "Not found");
	if (request.method !== "POST") return error(405, "Method not allowed");
	const url = new URL(request.url);
	const action = route.exec(url.pathname)?.[1];
	const raw = await readText(request, 4096, true);
	let body: unknown;
	try {
		body = raw === null ? undefined : JSON.parse(raw);
	} catch {
		return error(400, "Invalid request");
	}

	// An owner or admin approves, reads and reconciles work from Track's own pages.
	if (action === "register" || action === "approval" || action === "reconcile") {
		if (request.headers.get("origin") !== url.origin) return error(403, "Cross-origin request");
		const session = await getAuth().api.getSession({ headers: request.headers });
		if (!session) return error(401, "Not signed in");
		const parsed = v.safeParse(
			{ register: registration, approval, reconcile: reconciliation }[action],
			body,
		);
		if (!parsed.success) return error(400, "Invalid request");
		const { workspace, ...input } = parsed.output;
		const member = await findMembership(db, workspace, session.user.id);
		if (!member) return error(404, "Not found");
		if (!isAdminRole(member.profile.role))
			return error(403, "Only workspace admins can manage work");
		const stub = workspaceStub(member);
		const actor = member.profile.id;
		if (action === "register") return answer(await stub.registerWorkRun(actor, input));
		if (action === "approval") return answer(await stub.workRunApproval(actor, input));
		return answer(await stub.reconcileWorkRun(actor, input));
	}

	// The runner uses its agent key, never a browser session or an events source key.
	const key = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
	const lookup = key ? await findAgentByKey(db, key) : null;
	if (!lookup || lookup.status !== "live") {
		return error(401, lookup?.status === "expired" ? "Agent key expired" : "Invalid agent key");
	}
	const { agent } = lookup;
	// Work runs are not split by team yet, so a key limited to teams has none.
	if (agent.teamIds) return error(404, "Not found");
	const member = await findMembershipById(db, agent.workspaceId, agent.userId);
	if (member?.profile.role !== "agent") return error(404, "Not found");
	const stub = workspaceStub(member);
	if (action === "find") {
		const input = v.safeParse(findWorkRunInput, body);
		if (!input.success) return error(400, "Invalid lookup");
		return answer(await stub.findWorkRun(agent.userId, input.output));
	}
	if (action === "claim") {
		const input = v.safeParse(claimWorkRunInput, body);
		if (!input.success) return error(400, "Invalid claim");
		const { requestId, claimId, previousAttemptId } = input.output;
		// A retried claim can recover the same token without storing the token in Track.
		const mac = createHmac("sha256", env.BETTER_AUTH_SECRET)
			.update(
				JSON.stringify([
					"track-work-run",
					agent.workspaceId,
					agent.userId,
					requestId,
					claimId,
					previousAttemptId ?? null,
				]),
			)
			.digest("base64url");
		const token = `gwh_${mac}`;
		const claimed = await stub.claimWorkRun(agent.userId, input.output, hash(token));
		return "value" in claimed
			? answer({ ...claimed, value: { ...claimed.value, token } })
			: answer(claimed);
	}
	const parsed = v.safeParse(report, body);
	if (!parsed.success) return error(400, "Invalid report");
	const { token, ...input } = parsed.output;
	return answer(await stub.reportWorkRun(agent.userId, input, hash(token)));
}
