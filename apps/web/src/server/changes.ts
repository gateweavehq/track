import { db } from "./auth";
import { findAgentByKey } from "./auth/agents";
import { demoEnabled } from "./demo/mode";
import { findMembershipById, workspaceStub } from "./workspaces";

const reply = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** An agent key selects exactly one workspace. Never take its identity from the query string. */
export async function handleChanges(request: Request): Promise<Response> {
	if (demoEnabled()) return reply({ error: "Not found" }, 404);
	if (request.method !== "GET") return reply({ error: "Method not allowed" }, 405);
	const key = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
	const lookup = key ? await findAgentByKey(db, key) : null;
	if (lookup?.status !== "live") return reply({ error: "Invalid agent key" }, 401);
	const { agent } = lookup;
	const member = await findMembershipById(db, agent.workspaceId, agent.userId);
	if (member?.profile.role !== "agent") return reply({ error: "Not found" }, 404);
	const params = new URL(request.url).searchParams;
	for (const [name, value] of params) {
		if (
			(name !== "since" && name !== "limit") ||
			params.getAll(name).length !== 1 ||
			!/^\d+$/.test(value) ||
			!Number.isSafeInteger(Number(value))
		)
			return reply({ error: "Invalid change query" }, 400);
	}
	const limit = Number(params.get("limit") ?? 25);
	if (limit < 1 || limit > 50) return reply({ error: "Invalid limit" }, 400);
	return reply(
		await workspaceStub(member).changes(
			params.has("since") ? Number(params.get("since")) : undefined,
			limit,
			agent.teamIds ?? undefined,
		),
	);
}
