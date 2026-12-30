import { isAdminRole } from "@gateweave/track-protocol";
import * as v from "valibot";
import { rejectArrays } from "#/lib/server-input";
import { db, getAuth } from "./auth";
import { readText } from "./body";
import { findMembershipById, workspaceStub } from "./workspaces";

/**
 * The one read that hands out a team's intake secrets: the request form link's key and the
 * intake email address's key. They never replicate; an admin's browser asks for them here when
 * they open the sharing dialog. Membership and the admin role are checked against D1 in this
 * gateway, and the workspace's object checks the member's current role again before reading.
 * The answer is never cached, and the keys themselves stay out of every log and audit record.
 */

const route = /^\/api\/intake\/keys$/;
const input = rejectArrays(
	v.object({
		workspace: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(100)),
		team: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(100)),
	}),
);

export function isIntakeKeysRequest(url: URL): boolean {
	return route.test(url.pathname);
}

function answer(status: number, body: unknown): Response {
	return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function error(status: number, message: string): Response {
	return answer(status, { error: message });
}

export async function handleIntakeKeysRequest(request: Request): Promise<Response> {
	if (request.method !== "POST") return error(405, "Method not allowed");
	const url = new URL(request.url);
	if (request.headers.get("origin") !== url.origin) return error(403, "Cross-origin request");
	const raw = await readText(request, 1024, true);
	let body: unknown;
	try {
		body = raw === null ? undefined : JSON.parse(raw);
	} catch {
		return error(400, "Invalid request");
	}
	const data = v.safeParse(input, body);
	if (!data.success) return error(400, "Invalid request");

	const session = await getAuth().api.getSession({ headers: request.headers });
	const membership =
		session && (await findMembershipById(db, data.output.workspace, session.user.id));
	if (!membership) return error(404, "Not found");
	if (!isAdminRole(membership.profile.role))
		return error(403, "Only workspace admins can read a team's intake keys");

	const result = await workspaceStub(membership).teamIntakeKeys(
		membership.profile,
		data.output.team,
	);
	if (!result.ok) {
		return error(result.reason === "not_found" ? 404 : 403, result.message);
	}
	return answer(200, result.value);
}
