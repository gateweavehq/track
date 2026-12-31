import type { AgentByKey } from "../auth/agents";

const RUN_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

/** An optional grouping hint from a caller whose agent key has already been checked. */
export async function agentRunGroup(
	request: Request,
	{ workspaceId, userId, keyId }: Pick<AgentByKey, "workspaceId" | "userId" | "keyId">,
): Promise<string | undefined> {
	const id = request.headers.get("X-Gateweave-Run-Id");
	if (id?.length !== 36 || !RUN_ID.test(id)) return undefined;
	const scoped = JSON.stringify([workspaceId, userId, keyId, id.toLowerCase()]);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scoped));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
