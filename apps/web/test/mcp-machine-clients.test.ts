import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTrack } from "./track-worker";

// ID machine clients over MCP: an ID client_credentials token, checked against ID's JWKS, opens
// only the read tools of workspaces whose admins added its public client id.

const origin = "https://track.test";
const issuer = "https://id-machine.test";
const audience = `${origin}/mcp`;

let track: Awaited<ReturnType<typeof startTrack>>;
let publicJwk: JWK;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

beforeAll(async () => {
	const pair = await generateKeyPair("RS256");
	privateKey = pair.privateKey;
	publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "machine-test", alg: "RS256" };
	track = await startTrack(origin, {
		vars: { ID_ISSUER: issuer },
		outbound: async (_request, url) => {
			if (url.origin === issuer && url.pathname === "/api/auth/jwks") {
				return Response.json({ keys: [publicJwk] });
			}
			return undefined;
		},
	});
});

afterAll(async () => {
	await track?.dispose();
});

function authApi(path: string, cookie: string, body?: object) {
	return track.fetch(`${origin}/api/auth${path}`, {
		method: body ? "POST" : "GET",
		headers: {
			origin,
			...(body && { "content-type": "application/json" }),
			cookie,
		},
		body: body && JSON.stringify(body),
	});
}

async function signUp(email: string) {
	const signedUp = await track.fetch(`${origin}/api/auth/sign-up/email`, {
		method: "POST",
		headers: { "content-type": "application/json", origin },
		body: JSON.stringify({ name: "Maya Chen", email, password: "a-long-test-password" }),
	});
	expect(signedUp.status).toBe(200);
	return signedUp.headers
		.getSetCookie()
		.map((cookie) => cookie.split(";")[0])
		.join("; ");
}

async function machineToken(
	clientId: string,
	{
		scope = "track:read",
		aud = audience,
		iss = issuer,
		expiring = true,
	}: { scope?: string; aud?: string | string[]; iss?: string; expiring?: boolean } = {},
) {
	const jwt = new SignJWT({ scope, client_id: clientId, azp: clientId })
		.setProtectedHeader({ alg: "RS256", kid: "machine-test", typ: "at+jwt" })
		.setSubject(clientId)
		.setIssuer(iss)
		.setAudience(aud)
		.setIssuedAt();
	if (expiring) jwt.setExpirationTime("10m");
	return jwt.sign(privateKey);
}

async function connect(token: string) {
	const client = new Client({ name: "machine-reader", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
			fetch: track.fetch,
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		}),
	);
	return client;
}

async function writeCall(token: string, target = track) {
	return target.fetch(`${origin}/mcp`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 9,
			method: "tools/call",
			params: {
				name: "create_issue",
				arguments: { workspace: "acme", team: "ENG", title: "A write" },
			},
		}),
	});
}

describe("ID machine clients on MCP", () => {
	it("answers 503, not 401, while ID's keys cannot be reached", async () => {
		const faults = [
			async () => new Response("down", { status: 503 }),
			async () => new Response("not JSON"),
			async () => Response.json({}),
		];
		for (const fault of faults) {
			const cut = await startTrack(origin, {
				vars: { ID_ISSUER: issuer },
				outbound: async (_request, url) => (url.origin === issuer ? fault() : undefined),
			});
			try {
				const response = await writeCall(await machineToken("machine-client-cut"), cut);
				expect(response.status).toBe(503);
				expect(response.headers.get("retry-after")).toBe("60");
				expect(response.headers.get("www-authenticate")).toBeNull();
				await response.text();
			} finally {
				await cut.dispose();
			}
		}
	});

	it("lets an admin add one, opens read tools only, and refuses writes with the scope", async () => {
		const cookie = await signUp("machine-owner@example.com");
		const created = await authApi("/organization/create", cookie, { name: "Acme", slug: "acme" });
		expect(created.status).toBe(200);
		const { id: organizationId } = (await created.json()) as { id: string };
		const clientId = "machine-client-1";

		const added = await authApi("/machine-clients/add", cookie, { organizationId, clientId });
		expect(added.status).toBe(200);
		const listed = await authApi(`/machine-clients/list?organizationId=${organizationId}`, cookie);
		expect(await listed.json()).toEqual([
			expect.objectContaining({ clientId, addedBy: expect.any(String) }),
		]);

		const token = await machineToken(clientId);
		const client = await connect(token);
		const tools = await client.listTools();
		const waiting = (args: Record<string, unknown>) =>
			client.callTool({ name: "list_waiting", arguments: { workspace: "acme", ...args } });
		expect((await waiting({})).structuredContent).toEqual({ items: [], nextCursor: null });
		expect((await waiting({ workspace: "other" })).isError).toBe(true);
		expect((await waiting({ recipient: "owner" })).isError).toBe(true);
		expect((await waiting({ after: "unknown" })).isError).toBe(true);
		const workspace = await client.callTool({
			name: "get_workspace",
			arguments: { workspace: "acme" },
		});
		const prompts = await client.listPrompts();
		const triage = await client.getPrompt({ name: "triage_inbox" });
		await client.close();

		expect(prompts.prompts.map((prompt) => prompt.name).sort()).toEqual([
			"plan_issue",
			"triage_inbox",
			"what_changed_this_week",
		]);
		expect(triage.messages[0]?.content).toMatchObject({
			type: "text",
			text: expect.stringContaining("show the recommendations and stop"),
		});
		expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
			"get_insights",
			"get_issue",
			"get_workspace",
			"list_changes",
			"list_project_updates",
			"list_waiting",
			"list_workspaces",
			"search_issues",
		]);
		expect(workspace.structuredContent).toMatchObject({
			members: [
				{ email: expect.stringMatching(/^member-[0-9a-f]{12}@redacted\.invalid$/), role: "owner" },
			],
		});
		expect(JSON.stringify(workspace)).not.toContain("machine-owner@example.com");

		const write = await writeCall(token);
		expect(write.status).toBe(403);
		expect(await write.text()).toContain("track:read");

		const oversized = await track.fetchLarge(`${origin}/mcp`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify({ note: "x".repeat(1024 * 1024) }),
		});
		expect(oversized.status).toBe(413);
	});

	it("refuses clients nobody added, removed clients, wrong audiences and missing read scope", async () => {
		const cookie = await signUp("machine-admin@example.com");
		const created = await authApi("/organization/create", cookie, {
			name: "Removal",
			slug: "removal",
		});
		const { id: organizationId } = (await created.json()) as { id: string };
		const clientId = "machine-client-2";
		await authApi("/machine-clients/add", cookie, { organizationId, clientId });

		const stranger = await signUp("machine-stranger@example.com");
		const notAdmin = await authApi("/machine-clients/add", stranger, {
			organizationId,
			clientId: "machine-client-stranger",
		});
		expect(notAdmin.status).toBe(403);

		const unknown = await writeCall(await machineToken("machine-client-unknown"));
		expect(unknown.status).toBe(401);
		const wrongAudience = await writeCall(
			await machineToken(clientId, { aud: "https://track.test/elsewhere" }),
		);
		expect(wrongAudience.status).toBe(401);
		const moreThanOneAudience = await writeCall(
			await machineToken(clientId, { aud: [audience, "https://track.test/elsewhere"] }),
		);
		expect(moreThanOneAudience.status).toBe(401);
		const noExpiry = await writeCall(await machineToken(clientId, { expiring: false }));
		expect(noExpiry.status).toBe(401);
		const noScope = await writeCall(await machineToken(clientId, { scope: "other" }));
		expect(noScope.status).toBe(403);
		expect(await noScope.text()).toContain("track:read");

		const removed = await authApi("/machine-clients/remove", cookie, { organizationId, clientId });
		expect(removed.status).toBe(200);
		const afterRemoval = await writeCall(await machineToken(clientId));
		expect(afterRemoval.status).toBe(401);
	});

	it("leaves machine tokens off when the deployment names no ID issuer", async () => {
		const plain = await startTrack(origin);
		try {
			const response = await writeCall(await machineToken("machine-client-off"), plain);
			expect(response.status).toBe(401);
		} finally {
			await plain.dispose();
		}
	});
});
