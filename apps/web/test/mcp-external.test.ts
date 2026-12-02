import {
	Client,
	type OAuthClientInformationMixed,
	type OAuthClientProvider,
	type OAuthTokens,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTrack } from "./track-worker";

// The external MCP façade end to end: discovery, OAuth consent, curated read tools,
// cross-workspace isolation, redaction, revocation, audit and quotas against the built Worker.

const origin = "https://track.test";
const redirectUrl = "http://127.0.0.1:47199/callback";
const password = "a-long-test-password";

let track: Awaited<ReturnType<typeof startTrack>>;

beforeAll(async () => {
	track = await startTrack(origin, { vars: { EXTERNAL_MCP: "1" } });
});

afterAll(async () => {
	await track?.dispose();
});

class MemoryProvider implements OAuthClientProvider {
	client: OAuthClientInformationMixed | undefined;
	savedTokens: OAuthTokens | undefined;
	verifier = "";
	authorizationUrl: URL | undefined;

	get redirectUrl() {
		return redirectUrl;
	}
	get clientMetadata() {
		return {
			client_name: "External MCP test",
			redirect_uris: [redirectUrl],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		};
	}
	clientInformation() {
		return this.client;
	}
	saveClientInformation(client: OAuthClientInformationMixed) {
		this.client = client;
	}
	tokens() {
		return this.savedTokens;
	}
	saveTokens(tokens: OAuthTokens) {
		this.savedTokens = tokens;
	}
	saveCodeVerifier(verifier: string) {
		this.verifier = verifier;
	}
	codeVerifier() {
		return this.verifier;
	}
	redirectToAuthorization(url: URL) {
		this.authorizationUrl = url;
	}
}

interface Person {
	id: string;
	name: string;
	email: string;
	cookie: string;
}

async function authApi(
	path: string,
	cookie: string | null,
	body: object,
	extraHeaders: Record<string, string> = {},
) {
	const response = await track.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin,
			...(cookie && { cookie }),
			...extraHeaders,
		},
		body: JSON.stringify(body),
	});
	if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
	return response;
}

let signUpCount = 0;

async function signUp(name: string, email: string): Promise<Person> {
	signUpCount += 1;
	// Each signup is a different client here, so the shared auth abuse limit does not couple tests.
	const response = await authApi(
		"/sign-up/email",
		null,
		{ name, email, password },
		{
			"cf-connecting-ip": `198.51.100.${signUpCount}`,
		},
	);
	const { user } = (await response.json()) as { user: { id: string } };
	const cookie = response.headers
		.getSetCookie()
		.map((each) => each.split(";")[0])
		.join("; ");
	return { id: user.id, name, email, cookie };
}

async function workspace(owner: Person, name: string, slug: string) {
	const response = await authApi("/organization/create", owner.cookie, { name, slug });
	const { id } = (await response.json()) as { id: string };
	const member = { id: owner.id, name: owner.name, email: owner.email, image: null, role: "owner" };
	const teamId = crypto.randomUUID();
	expect(
		await track.mutate(id, member, {
			name: "team.create",
			args: { id: teamId, key: "ENG", name: "Engineering" },
		}),
	).toMatchObject({ ok: true });
	return { id, teamId, member };
}

async function connectExternal(
	person: Person,
	workspaceId: string,
	seed?: OAuthClientInformationMixed,
	clientIp?: string,
) {
	const provider = new MemoryProvider();
	if (seed) provider.saveClientInformation(seed);
	const transport = () =>
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp/external`), {
			authProvider: provider,
			fetch: track.fetch,
			requestInit: clientIp ? { headers: { "cf-connecting-ip": clientIp } } : undefined,
		});
	const client = new Client({ name: "external-test", version: "1.0.0" });
	await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
	const authorize = provider.authorizationUrl;
	if (!authorize) throw new Error("The client was never sent to authorize");
	expect(authorize.searchParams.get("resource")).toBe(`${origin}/mcp/external`);
	expect(authorize.searchParams.get("scope")).toContain("track:external-read");
	const toWorkspace = await track.fetch(authorize, { headers: { cookie: person.cookie } });
	expect(toWorkspace.status).toBe(200);
	const choose = new URL(((await toWorkspace.json()) as { url: string }).url, origin);
	expect(choose.pathname).toBe("/oauth/workspace");
	const chosen = await authApi("/oauth2/choose-external-workspace", person.cookie, {
		workspaceId,
		oauth_query: choose.search.slice(1),
	});
	const { oauthQuery } = (await chosen.json()) as { oauthQuery: string };
	const continued = await authApi("/oauth2/continue", person.cookie, {
		postLogin: true,
		oauth_query: oauthQuery,
	});
	const consent = new URL(((await continued.json()) as { url: string }).url, origin);
	expect(consent.pathname).toBe("/oauth/consent");
	const decision = await authApi("/oauth2/consent", person.cookie, {
		accept: true,
		oauth_query: consent.search.slice(1),
	});
	const callback = new URL(((await decision.json()) as { url: string }).url);
	expect(`${callback.origin}${callback.pathname}`).toBe(redirectUrl);
	await transport().finishAuth(callback.searchParams);
	await client.connect(transport());
	return { client, provider };
}

describe("the read-only external MCP façade", () => {
	it("discovers, consents, reads only curated tools, redacts, audits and revokes", async () => {
		const owner = await signUp("Elena External", "elena.external@example.com");
		const acme = await workspace(owner, "External Acme", "external-acme");
		expect(
			await track.mutate(acme.id, acme.member, {
				name: "issue.create",
				args: {
					id: "external-issue",
					teamId: acme.teamId,
					title: "Read me externally",
					description: "A narrow read",
					assigneeId: owner.id,
					sortOrder: "a0",
				},
			}),
		).toMatchObject({ ok: true });
		await workspace(owner, "Other Acme", "other-acme");
		const outsider = await signUp("Otto Outside", "otto.outside@example.com");
		await workspace(outsider, "Outside Acme", "outside-acme");

		const metadata = await track.fetch(
			`${origin}/.well-known/oauth-protected-resource/mcp/external`,
		);
		expect(metadata.status).toBe(200);
		expect(await metadata.json()).toMatchObject({
			resource: `${origin}/mcp/external`,
			authorization_servers: [`${origin}/api/auth`],
			scopes_supported: ["track:external-read"],
			dpop_signing_alg_values_supported: ["EdDSA", "ES256", "ES512", "PS256", "RS256"],
			dpop_bound_access_tokens_required: false,
		});
		const operatorMetadata = await track.fetch(
			`${origin}/.well-known/oauth-protected-resource/mcp`,
		);
		expect(await operatorMetadata.json()).toMatchObject({
			scopes_supported: ["track"],
			dpop_signing_alg_values_supported: ["EdDSA", "ES256", "ES512", "PS256", "RS256"],
			dpop_bound_access_tokens_required: false,
		});
		const rootMetadata = await track.fetch(`${origin}/.well-known/oauth-protected-resource`);
		const rootDocument = (await rootMetadata.json()) as { scopes_supported?: string[] };
		expect(rootDocument.scopes_supported).toEqual(["track"]);
		const unauthenticated = await track.fetch(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(unauthenticated.status).toBe(401);
		expect(unauthenticated.headers.get("www-authenticate")).toContain(
			`${origin}/.well-known/oauth-protected-resource/mcp/external`,
		);

		const { client, provider } = await connectExternal(owner, acme.id);
		const { tools } = await client.listTools();
		expect((await client.listPrompts()).prompts).toEqual([]);
		expect(tools.map((tool) => tool.name).sort()).toEqual([
			"get_issue",
			"list_workspaces",
			"search_issues",
		]);
		const listed = (await client.callTool({ name: "list_workspaces", arguments: {} }))
			.structuredContent as { workspaces: { slug: string }[] };
		expect(listed.workspaces).toEqual([
			expect.objectContaining({ slug: "external-acme", name: "External Acme", role: "owner" }),
		]);

		const issue = await client.callTool({
			name: "get_issue",
			arguments: { workspace: "external-acme", key: "ENG-1" },
		});
		expect(issue.isError).toBeFalsy();
		expect(issue.structuredContent).toMatchObject({
			key: "ENG-1",
			title: "Read me externally",
			assignee: expect.stringMatching(/^member-[0-9a-f]{12}@redacted\.invalid$/),
			creator: expect.stringMatching(/^member-[0-9a-f]{12}@redacted\.invalid$/),
		});
		expect(JSON.stringify(issue.structuredContent)).not.toContain(owner.email);

		await expect(
			client.callTool({
				name: "create_issue",
				arguments: { workspace: "external-acme", team: "ENG", title: "Must not write" },
			}),
		).rejects.toThrow("create_issue");
		const cross = await client.callTool({
			name: "search_issues",
			arguments: { workspace: "outside-acme", limit: 1 },
		});
		expect(cross.isError).toBe(true);
		const capped = await client.callTool({
			name: "search_issues",
			arguments: { workspace: "external-acme", limit: 201 },
		});
		expect(capped.isError).toBe(true);

		const audits = await track.db
			.prepare(
				"SELECT tool, workspace_slug, outcome, input_hash FROM external_mcp_audit WHERE client_id = ? ORDER BY created_at",
			)
			.bind(provider.client?.client_id ?? "")
			.all<{ tool: string; workspace_slug: string | null; outcome: string; input_hash: string }>();
		expect(audits.results).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ tool: "list_workspaces", outcome: "success" }),
				expect.objectContaining({
					tool: "get_issue",
					workspace_slug: "external-acme",
					outcome: "success",
				}),
				expect.objectContaining({
					tool: "create_issue",
					workspace_slug: "external-acme",
					outcome: "refused",
				}),
				expect.objectContaining({
					tool: "search_issues",
					workspace_slug: "outside-acme",
					outcome: "refused",
				}),
			]),
		);
		for (const row of audits.results) expect(row.input_hash).toMatch(/^[0-9a-f]{64}$/);

		const refreshed = await track.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: provider.client?.client_id ?? "",
				refresh_token: provider.savedTokens?.refresh_token ?? "",
				resource: `${origin}/mcp/external`,
			}),
		});
		expect(refreshed.status).toBe(200);
		const renewed = (await refreshed.json()) as { access_token?: string };
		const renewedCall = await track.fetch(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${renewed.access_token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(renewedCall.status).toBe(200);

		await track.db
			.prepare("DELETE FROM oauth_consent WHERE client_id = ? AND user_id = ?")
			.bind(provider.client?.client_id ?? "", owner.id)
			.run();
		const token = provider.savedTokens?.access_token;
		expect(token).toBeTruthy();
		const revoked = await track.fetch(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(revoked.status).toBe(401);
		await client.close();
	});

	it("refuses to mix external read access with operator access", async () => {
		const owner = await signUp("Mina Mixed", "mina.mixed@example.com");
		const provider = new MemoryProvider();
		const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp/external`), {
			authProvider: provider,
			fetch: track.fetch,
		});
		const client = new Client({ name: "mixed-scope-test", version: "1.0.0" });
		await expect(client.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
		if (!provider.client || !provider.authorizationUrl)
			throw new Error("registration did not happen");

		for (const resource of [`${origin}/mcp`, `${origin}/mcp/external`]) {
			const mixed = new URL(`${origin}/api/auth/oauth2/authorize`);
			mixed.search = new URLSearchParams({
				response_type: "code",
				client_id: provider.client.client_id,
				redirect_uri: redirectUrl,
				scope: "openid offline_access track track:external-read",
				resource,
				code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
				code_challenge_method: "S256",
				state: `mixed-${resource.endsWith("/external") ? "external" : "operator"}`,
			}).toString();
			const response = await track.fetch(mixed, {
				headers: { cookie: owner.cookie },
				redirect: "manual",
			});
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				message: "External read access cannot be combined with operator access",
			});
		}

		const baseParameters = new URLSearchParams({
			response_type: "code",
			client_id: provider.client.client_id,
			redirect_uri: redirectUrl,
			scope: "openid offline_access track track:external-read",
			resource: `${origin}/mcp`,
			code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
			code_challenge_method: "S256",
			state: "mixed-post",
		});
		const posted = await track.fetch(`${origin}/api/auth/oauth2/authorize?scope=openid`, {
			method: "POST",
			headers: {
				cookie: owner.cookie,
				origin,
				"content-type": "application/x-www-form-urlencoded",
			},
			body: baseParameters,
			redirect: "manual",
		});
		expect(posted.status).toBe(400);
		expect(await posted.json()).toMatchObject({
			message: "External read access cannot be combined with operator access",
		});

		const noScope = new URL(`${origin}/api/auth/oauth2/authorize`);
		noScope.search = new URLSearchParams({
			response_type: "code",
			client_id: provider.client.client_id,
			redirect_uri: redirectUrl,
			resource: `${origin}/mcp`,
			code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
			code_challenge_method: "S256",
			state: "mixed-default",
		}).toString();
		const defaulted = await track.fetch(noScope, {
			headers: { cookie: owner.cookie },
			redirect: "manual",
		});
		expect(defaulted.status).toBe(400);
		expect(await defaulted.json()).toMatchObject({
			message: "External read access cannot be combined with operator access",
		});

		await client.close();
	});

	it("caps external bodies and hidden-tool audit writes", async () => {
		const owner = await signUp("Abby Audit", "abby.audit@example.com");
		const acme = await workspace(owner, "Audit Acme", "audit-acme");
		const { client, provider } = await connectExternal(owner, acme.id);
		const token = provider.savedTokens?.access_token;
		expect(token).toBeTruthy();

		const tooLarge = JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/list",
			padding: "x".repeat(1024 * 1024),
		});
		const large = await track.fetchLarge(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: tooLarge,
		});
		expect(large.status).toBe(413);

		const longWorkspace = `audit-acme-${"w".repeat(150)}`;
		const longTool = `hidden-${"t".repeat(150)}`;
		const batch = Array.from({ length: 12 }, (_, n) => ({
			jsonrpc: "2.0",
			id: n + 1,
			method: "tools/call",
			params: {
				name: `${longTool}-${n}`,
				arguments: { workspace: longWorkspace },
			},
		}));
		const response = await track.fetch(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify(batch),
		});
		expect(response.status).toBeLessThan(500);
		const rows = await track.db
			.prepare(
				"SELECT tool, workspace_slug FROM external_mcp_audit WHERE client_id = ? AND tool LIKE 'hidden-%'",
			)
			.bind(provider.client?.client_id ?? "")
			.all<{ tool: string; workspace_slug: string }>();
		expect(rows.results).toHaveLength(1);
		for (const row of rows.results) {
			expect(row.tool.length).toBeLessThanOrEqual(128);
			expect(row.workspace_slug.length).toBeLessThanOrEqual(128);
		}
		await client.close();
	});

	it("charges cross-workspace probes against the pinned workspace allowance", async () => {
		const owner = await signUp("Paula Probe", "paula.probe@example.com");
		const limited = await workspace(owner, "Probe Space", "probe-space");
		const { client } = await connectExternal(owner, limited.id, undefined, "203.0.113.90");
		for (let n = 0; n < 30; n++) {
			const probe = await client.callTool({
				name: "search_issues",
				arguments: { workspace: "probe-other", limit: 1 },
			});
			expect(probe.isError).toBe(true);
			expect(JSON.stringify(probe.content)).toContain("not approved");
		}
		// 30 probes spend the caller's allowance in their own pinned workspace, so the next real
		// call there is rate limited — without the charge in the workspace branch it would pass.
		const real = await client.callTool({
			name: "search_issues",
			arguments: { workspace: "probe-space", limit: 1 },
		});
		expect(real.isError).toBe(true);
		expect(JSON.stringify(real.content)).toContain("Rate limit exceeded");
		await client.close();
	});

	it("stays closed and unadvertised without the staging gate", async () => {
		const offOrigin = "https://track-off.test";
		const off = await startTrack(offOrigin);
		try {
			const metadata = await off.fetch(
				`${offOrigin}/.well-known/oauth-protected-resource/mcp/external`,
			);
			expect(metadata.status).not.toBe(200);
			const endpoint = await off.fetch(`${offOrigin}/mcp/external`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			});
			expect(endpoint.status).toBe(404);
			const issuer = await off.fetch(
				`${offOrigin}/.well-known/oauth-authorization-server/api/auth`,
			);
			expect(issuer.status).toBe(200);
			expect((await issuer.json()) as { scopes_supported?: string[] }).not.toMatchObject({
				scopes_supported: expect.arrayContaining(["track:external-read"]),
			});
			for (const path of [
				"/.well-known/oauth-protected-resource",
				"/.well-known/oauth-protected-resource/mcp",
			]) {
				const operator = await off.fetch(`${offOrigin}${path}`);
				expect(operator.status).toBe(200);
				expect(await operator.json()).toMatchObject({
					scopes_supported: ["track"],
					dpop_signing_alg_values_supported: ["EdDSA", "ES256", "ES512", "PS256", "RS256"],
				});
			}
		} finally {
			await off.dispose();
		}
	});

	it("enforces the per-client workspace quota", async () => {
		const owner = await signUp("Rhea Rate", "rhea.rate@example.com");
		const limited = await workspace(owner, "Rate Limited", "rate-limited");
		const { client, provider } = await connectExternal(owner, limited.id);
		for (let n = 0; n < 25; n++) {
			const listed = await client.callTool({
				name: "search_issues",
				arguments: { workspace: "rate-limited", limit: 1 },
			});
			expect((listed as { isError?: unknown }).isError).not.toBe(true);
		}

		// Hidden calls consume quota like visible ones: 25 accepted plus 10 hidden pass the
		// 30-a-minute workspace quota, so the next visible call only fails when they count.
		const hidden = Array.from({ length: 10 }, (_, n) => ({
			jsonrpc: "2.0",
			id: n + 100,
			method: "tools/call",
			params: { name: `quota-hidden-${n}`, arguments: { workspace: "rate-limited" } },
		}));
		const batch = await track.fetch(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${provider.savedTokens?.access_token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify(hidden),
		});
		expect(batch.status).toBeLessThan(500);
		const hiddenRows = await track.db
			.prepare(
				"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND tool LIKE 'quota-hidden-%'",
			)
			.bind(provider.client?.client_id ?? "")
			.first<{ n: number }>();
		expect(hiddenRows?.n).toBe(1);

		const over = await client.callTool({
			name: "search_issues",
			arguments: { workspace: "rate-limited", limit: 1 },
		});
		expect(over.isError).toBe(true);
		expect(JSON.stringify(over.content)).toContain("Rate limit exceeded");
		const repeated = await client.callTool({
			name: "search_issues",
			arguments: { workspace: "rate-limited", limit: 1 },
		});
		expect(repeated.isError).toBe(true);
		const refused = await track.db
			.prepare(
				"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND tool = 'search_issues' AND outcome = 'refused'",
			)
			.bind(provider.client?.client_id ?? "")
			.first<{ n: number }>();
		expect(refused?.n).toBe(1);

		// A cross-workspace refusal is a different kind, so it is audited even though this
		// caller's rate-limit and hidden-tool refusal audits for the minute are already used.
		await workspace(owner, "Rate Other", "rate-other");
		const firstProbe = await client.callTool({
			name: "search_issues",
			arguments: { workspace: "rate-other", limit: 1 },
		});
		expect(firstProbe.isError).toBe(true);
		const workspaceRows = async (clientId: string) =>
			track.db
				.prepare(
					"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND outcome = 'refused' AND workspace_slug = 'rate-other'",
				)
				.bind(clientId)
				.first<{ n: number }>();
		expect((await workspaceRows(provider.client?.client_id ?? ""))?.n).toBe(1);

		// A second probe by the same caller in the same minute leaves no second row.
		const secondProbe = await client.callTool({
			name: "search_issues",
			arguments: { workspace: "rate-other", limit: 1 },
		});
		expect(secondProbe.isError).toBe(true);
		expect((await workspaceRows(provider.client?.client_id ?? ""))?.n).toBe(1);

		// A second client approved for the same workspace still gets its own refusal row.
		const second = await connectExternal(owner, limited.id, undefined, "203.0.113.88");
		expect(second.provider.client?.client_id).not.toBe(provider.client?.client_id);
		const otherProbe = await second.client.callTool({
			name: "search_issues",
			arguments: { workspace: "rate-other", limit: 1 },
		});
		expect(otherProbe.isError).toBe(true);
		expect((await workspaceRows(second.provider.client?.client_id ?? ""))?.n).toBe(1);
		await second.client.close();

		// A second person approved for the same workspace still gets their own refusal row even
		// when both share one client id, as every user of a hosted AI client does.
		const member = await signUp("Mary Member", "mary.member@example.com");
		await track.db
			.prepare(
				"INSERT INTO member(id, organization_id, user_id, role, created_at) VALUES(?,?,?,?,?)",
			)
			.bind(`member-${member.id}`, limited.id, member.id, "member", Date.now())
			.run();
		const shared = await connectExternal(member, limited.id, provider.client);
		expect(shared.provider.client?.client_id).toBe(provider.client?.client_id);
		const memberProbe = await shared.client.callTool({
			name: "search_issues",
			arguments: { workspace: "rate-other", limit: 1 },
		});
		expect(memberProbe.isError).toBe(true);
		const memberRows = await track.db
			.prepare(
				"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND user_id = ? AND outcome = 'refused' AND workspace_slug = 'rate-other'",
			)
			.bind(provider.client?.client_id ?? "", member.id)
			.first<{ n: number }>();
		expect(memberRows?.n).toBe(1);
		await shared.client.close();
		await client.close();
	});
});
