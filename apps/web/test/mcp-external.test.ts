import { createHash } from "node:crypto";
import {
	Client,
	type OAuthClientInformationMixed,
	type OAuthClientProvider,
	type OAuthTokens,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startTrack } from "./track-worker";

// The external MCP façade end to end: discovery, OAuth consent, curated read tools,
// cross-workspace isolation, redaction, revocation, audit and quotas against the built Worker.

const origin = "https://track.test";
const redirectUrl = "http://127.0.0.1:47199/callback";
const password = "a-long-test-password";

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (typeof value === "object" && value !== null) {
		return `{${Object.keys(value)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
			.join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

function canonicalInputHash(input: unknown): string {
	return createHash("sha256").update(stableJson(input)).digest("hex");
}

let track: Awaited<ReturnType<typeof startTrack>>;
let sharedClientRegistration: OAuthClientInformationMixed | undefined;

beforeAll(async () => {
	track = await startTrack(origin, { vars: { EXTERNAL_MCP: "1" } });
	// Dynamic registration is rate limited. OAuth-only cases share this one client. The first
	// end-to-end case uses it before any audit rows exist; later audit cases register their own.
	const provider = new MemoryProvider();
	const client = new Client({ name: "external-registration-seed", version: "1.0.0" });
	const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp/external`), {
		authProvider: provider,
		fetch: track.fetch,
	});
	await expect(client.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
	sharedClientRegistration = provider.client;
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

let workspaceCount = 0;
async function workspace(owner: Person, name: string, slug: string) {
	workspaceCount += 1;
	// Like the signups, each workspace comes from a different client, so the shared abuse limit
	// does not couple the tests in this file.
	const response = await authApi(
		"/organization/create",
		owner.cookie,
		{ name, slug },
		{
			"cf-connecting-ip": `198.51.101.${workspaceCount}`,
		},
	);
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
	// Ask for every identity scope a client may plausibly request; the external resource itself
	// decides which of them may reach the token.
	authorize.searchParams.set("scope", "openid profile email offline_access track:external-read");
	const toWorkspace = await track.fetch(authorize, {
		headers: { cookie: person.cookie, accept: "application/json" },
	});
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

function accessTokenPayload(token: string): { consent_id?: string; scope?: string } {
	const encoded = token.split(".")[1];
	if (!encoded) throw new Error("The access token is not a JWT");
	const base64 = encoded.replaceAll("-", "+").replaceAll("_", "/");
	const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
	return JSON.parse(atob(padded)) as { consent_id?: string; scope?: string };
}

async function refreshExternal(
	clientId: string,
	refreshToken: string,
	resource: string | null = `${origin}/mcp/external`,
) {
	const body = new URLSearchParams({
		grant_type: "refresh_token",
		client_id: clientId,
		refresh_token: refreshToken,
	});
	if (resource !== null) body.set("resource", resource);
	return track.fetch(`${origin}/api/auth/oauth2/token`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded", origin },
		body,
	});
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

		const { client, provider } = await connectExternal(owner, acme.id, sharedClientRegistration);
		const grantedScopes = accessTokenPayload(provider.savedTokens?.access_token ?? "").scope?.split(
			" ",
		);
		expect(grantedScopes).toEqual(
			expect.arrayContaining(["offline_access", "track:external-read"]),
		);
		expect(grantedScopes).not.toContain("profile");
		expect(grantedScopes).not.toContain("email");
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
				"SELECT tool, workspace_slug, outcome, input_hash, created_at, finished_at FROM external_mcp_audit WHERE client_id = ? ORDER BY created_at",
			)
			.bind(provider.client?.client_id ?? "")
			.all<{
				tool: string;
				workspace_slug: string | null;
				outcome: string;
				input_hash: string;
				created_at: number;
				finished_at: number | null;
			}>();
		expect(audits.results).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					tool: "list_workspaces",
					workspace_slug: "external-acme",
					outcome: "success",
				}),
				expect.objectContaining({
					tool: "get_issue",
					workspace_slug: "external-acme",
					outcome: "success",
				}),
				expect.objectContaining({
					tool: "hidden-tool",
					workspace_slug: "external-acme",
					outcome: "refused",
				}),
				expect.objectContaining({
					tool: "search_issues",
					workspace_slug: "external-acme",
					outcome: "refused",
				}),
			]),
		);
		for (const row of audits.results) {
			expect(row.input_hash).toMatch(/^[0-9a-f]{64}$/);
			expect(row.outcome).not.toBe("started");
			expect(row.finished_at).toEqual(expect.any(Number));
			expect(row.finished_at).toBeGreaterThanOrEqual(row.created_at);
		}
		const pruneIndex = await track.db
			.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
			.bind("externalMcpAudit_created_idx")
			.first();
		expect(pruneIndex).toBeTruthy();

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
		if (!sharedClientRegistration) throw new Error("The shared client was not registered");
		provider.saveClientInformation(sharedClientRegistration);
		const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp/external`), {
			authProvider: provider,
			fetch: track.fetch,
		});
		const client = new Client({ name: "mixed-scope-test", version: "1.0.0" });
		await expect(client.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
		if (!provider.client || !provider.authorizationUrl)
			throw new Error("registration did not happen");
		const registeredClientId = provider.client.client_id;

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
			headers: { cookie: owner.cookie, accept: "application/json" },
			redirect: "manual",
		});
		expect(defaulted.status).toBe(200);
		const redirect = (await defaulted.json()) as { url?: string };
		const consent = new URL(redirect.url ?? "", origin);
		expect(consent.pathname).toBe("/oauth/consent");
		const defaultScopes = consent.searchParams.get("scope")?.split(" ");
		expect(defaultScopes).toEqual(["openid", "profile", "email", "offline_access", "track"]);
		expect(defaultScopes).not.toContain("track:external-read");

		const postParameters = new URLSearchParams({
			response_type: "code",
			client_id: provider.client.client_id,
			redirect_uri: redirectUrl,
			resource: `${origin}/mcp`,
			code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
			code_challenge_method: "S256",
			state: "mixed-default-post",
		});
		const postedDefault = await track.fetch(`${origin}/api/auth/oauth2/authorize`, {
			method: "POST",
			headers: {
				cookie: owner.cookie,
				origin,
				"content-type": "application/x-www-form-urlencoded",
				accept: "application/json",
			},
			body: postParameters,
			redirect: "manual",
		});
		expect(postedDefault.status).toBe(200);
		const postedRedirect = (await postedDefault.json()) as { url?: string };
		const postedConsent = new URL(postedRedirect.url ?? "", origin);
		expect(postedConsent.pathname).toBe("/oauth/consent");
		expect(postedConsent.searchParams.get("scope")?.split(" ")).toEqual([
			"openid",
			"profile",
			"email",
			"offline_access",
			"track",
		]);

		const consentCount = async () =>
			(
				await track.db
					.prepare("SELECT count(*) AS n FROM oauth_consent WHERE client_id = ? AND user_id = ?")
					.bind(registeredClientId, owner.id)
					.first<{ n: number }>()
			)?.n;
		expect(await consentCount()).toBe(0);
		const externalOnly = "openid offline_access track:external-read";
		const authorize = async (method: "GET" | "POST", resource?: string) => {
			const parameters = new URLSearchParams({
				response_type: "code",
				client_id: registeredClientId,
				redirect_uri: redirectUrl,
				scope: externalOnly,
				code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
				code_challenge_method: "S256",
				state: `external-${method.toLowerCase()}-${resource ? "other" : "missing"}-resource`,
			});
			if (resource) parameters.set("resource", resource);
			if (method === "GET") {
				const request = new URL(`${origin}/api/auth/oauth2/authorize`);
				request.search = parameters.toString();
				return track.fetch(request, { headers: { cookie: owner.cookie }, redirect: "manual" });
			}
			return track.fetch(`${origin}/api/auth/oauth2/authorize`, {
				method: "POST",
				headers: {
					cookie: owner.cookie,
					origin,
					"content-type": "application/x-www-form-urlencoded",
				},
				body: parameters,
				redirect: "manual",
			});
		};
		for (const method of ["GET", "POST"] as const) {
			for (const resource of [undefined, `${origin}/mcp`] as const) {
				const response = await authorize(method, resource);
				expect(response.status).toBe(400);
				expect(await response.json()).toMatchObject({
					error: "invalid_target",
					error_description: "External read access requires the external MCP resource",
				});
			}
		}
		expect(await consentCount()).toBe(0);

		const narrowClientId = `narrow-${crypto.randomUUID()}`;
		const now = Date.now();
		await track.db
			.prepare(
				`INSERT INTO oauth_client (
					id, client_id, redirect_uris, application_type, token_endpoint_auth_method,
					grant_types, response_types, scopes, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				`oauth-client-${crypto.randomUUID()}`,
				narrowClientId,
				JSON.stringify([redirectUrl]),
				"native",
				"none",
				JSON.stringify(["authorization_code", "refresh_token"]),
				JSON.stringify(["code"]),
				JSON.stringify(["openid", "track"]),
				now,
				now,
			)
			.run();
		const narrowRequest = new URL(`${origin}/api/auth/oauth2/authorize`);
		narrowRequest.search = new URLSearchParams({
			response_type: "code",
			client_id: narrowClientId,
			redirect_uri: redirectUrl,
			code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
			code_challenge_method: "S256",
			state: "narrow-default",
		}).toString();
		const narrowDefault = await track.fetch(narrowRequest, {
			headers: { cookie: owner.cookie, accept: "application/json" },
			redirect: "manual",
		});
		expect(narrowDefault.status).toBe(200);
		const narrowRedirect = (await narrowDefault.json()) as { url?: string };
		const narrowConsent = new URL(narrowRedirect.url ?? "", origin);
		expect(narrowConsent.pathname).toBe("/oauth/consent");
		expect(narrowConsent.searchParams.get("scope")?.split(" ")).toEqual(["openid", "track"]);

		await client.close();
	});

	it("keeps each refreshed external token on its approved workspace", async () => {
		const owner = await signUp("Rita Refresh", "rita.refresh@example.com");
		const alpha = await workspace(owner, "Alpha Space", "alpha-space");
		const beta = await workspace(owner, "Beta Space", "beta-space");
		const first = await connectExternal(owner, alpha.id, sharedClientRegistration);
		const clientId = first.provider.client?.client_id ?? "";
		const firstRefresh = first.provider.savedTokens?.refresh_token ?? "";
		expect(clientId).toBeTruthy();
		expect(firstRefresh).toBeTruthy();
		const seed = first.provider.client;
		await first.client.close();

		const second = await connectExternal(owner, beta.id, seed);
		const secondRefresh = second.provider.savedTokens?.refresh_token ?? "";
		expect(secondRefresh).toBeTruthy();
		await second.client.close();
		const consents = await track.db
			.prepare("SELECT id, reference_id FROM oauth_consent WHERE client_id = ? AND user_id = ?")
			.bind(clientId, owner.id)
			.all<{ id: string; reference_id: string | null }>();
		const workspaceByConsent = new Map(
			consents.results.map(
				(row: { id: string; reference_id: string | null }) => [row.id, row.reference_id] as const,
			),
		);
		expect([...workspaceByConsent.values()].sort()).toEqual([alpha.id, beta.id].sort());

		const refreshed = await refreshExternal(clientId, firstRefresh);
		expect(refreshed.status).toBe(200);
		const renewed = (await refreshed.json()) as { access_token?: string };
		const payload = accessTokenPayload(renewed.access_token ?? "");
		expect(payload.consent_id).toBeTruthy();
		expect(workspaceByConsent.get(payload.consent_id ?? "")).toBe(alpha.id);

		await track.db
			.prepare("UPDATE oauth_refresh_token SET resources = NULL WHERE token = ?")
			.bind(createHash("sha256").update(secondRefresh).digest("base64url"))
			.run();
		const withoutTarget = await refreshExternal(clientId, secondRefresh, null);
		expect(withoutTarget.status).toBe(400);
		expect(await withoutTarget.json()).toMatchObject({
			error: "invalid_target",
			error_description: "External read access requires the external MCP resource",
		});
		const selfHealAttempt = await refreshExternal(clientId, secondRefresh);
		expect(selfHealAttempt.status).toBe(400);
		expect(await selfHealAttempt.json()).toMatchObject({
			error: "invalid_target",
			error_description: "External read access requires the external MCP resource",
		});
		await track.db
			.prepare("UPDATE oauth_refresh_token SET resources = ? WHERE token = ?")
			.bind(
				JSON.stringify([`${origin}/mcp/external`]),
				createHash("sha256").update(secondRefresh).digest("base64url"),
			)
			.run();

		const refreshRows = await track.db
			.prepare(
				"SELECT id, reference_id FROM oauth_refresh_token WHERE client_id = ? AND user_id = ?",
			)
			.bind(clientId, owner.id)
			.all<{ id: string; reference_id: string | null }>();
		const betaRow = refreshRows.results.find(
			(row: { id: string; reference_id: string | null }) => row.reference_id === beta.id,
		);
		expect(betaRow).toBeTruthy();
		await track.db
			.prepare("UPDATE oauth_refresh_token SET reference_id = NULL WHERE id = ?")
			.bind(betaRow?.id ?? "")
			.run();

		const refused = await refreshExternal(clientId, secondRefresh);
		expect(refused.status).toBe(400);
		expect(await refused.text()).toContain("External access requires an approved workspace");
	});

	it("pins token hook backup checks, repeated resources and missing-row logs", async () => {
		const repeated = new URLSearchParams({
			grant_type: "refresh_token",
			client_id: "missing-client",
			refresh_token: "missing-refresh",
		});
		repeated.append("resource", `${origin}/mcp/external`);
		repeated.append("resource", `${origin}/mcp`);
		const several = await track.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: repeated,
		});
		expect(several.status).toBe(400);
		expect(await several.json()).toMatchObject({ error: "invalid_target" });

		const missing = await refreshExternal("missing-client", "missing-refresh");
		expect(missing.status).toBe(400);
		expect(track.logs.some((log) => log.message.includes("found no refresh grant"))).toBe(true);

		const repeatedAuthorize = new URLSearchParams({
			response_type: "code",
			client_id: "missing-client",
			scope: "track",
		});
		repeatedAuthorize.append("resource", `${origin}/mcp/external`);
		repeatedAuthorize.append("resource", `${origin}/mcp`);
		const severalAuthorize = await track.fetch(`${origin}/api/auth/oauth2/authorize`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: repeatedAuthorize,
		});
		expect(severalAuthorize.status).toBe(400);
		expect(await severalAuthorize.json()).toMatchObject({ error: "invalid_target" });
		const repeatedGet = new URL(`${origin}/api/auth/oauth2/authorize`);
		repeatedGet.search = new URLSearchParams({
			response_type: "code",
			client_id: "missing-client",
			scope: "track",
		}).toString();
		repeatedGet.searchParams.append("resource", `${origin}/mcp/external`);
		repeatedGet.searchParams.append("resource", `${origin}/mcp`);
		const severalGet = await track.fetch(repeatedGet, { headers: { origin } });
		expect(severalGet.status).toBe(400);
		expect(await severalGet.json()).toMatchObject({ error: "invalid_target" });

		const missingCode = await track.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				client_id: "missing-client",
				code: `missing-${crypto.randomUUID()}`,
			}),
		});
		expect(missingCode.status).toBe(400);
		expect(track.logs.some((log) => log.message.includes("found no authorization code"))).toBe(
			true,
		);

		const code = `code-${crypto.randomUUID()}`;
		const identifier = createHash("sha256").update(code).digest("base64url");
		const now = Date.now();
		await track.db
			.prepare(
				"INSERT INTO verification(id,identifier,value,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?)",
			)
			.bind(
				`verification-${crypto.randomUUID()}`,
				identifier,
				JSON.stringify({ query: { scope: "openid offline_access track:external-read" } }),
				now + 60000,
				now,
				now,
			)
			.run();
		const exchanged = await track.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				client_id: "missing-client",
				code,
			}),
		});
		expect(exchanged.status).toBe(400);
		expect(await exchanged.json()).toMatchObject({
			error: "invalid_target",
			error_description: "External read access requires the external MCP resource",
		});
	});

	it("enforces the access-token resource fence through real token issuance", async () => {
		const looseResource = `${origin}/loose`;
		const clientId = `machine-${crypto.randomUUID()}`;
		const secret = `secret-${crypto.randomUUID()}`;
		const secretHash = createHash("sha256").update(secret).digest("base64url");
		const now = Date.now();
		await track.db.batch([
			track.db
				.prepare(
					"INSERT INTO oauth_resource(id,identifier,name,allowed_scopes,created_at,updated_at) VALUES(?,?,?,?,?,?)",
				)
				.bind(
					`resource-${crypto.randomUUID()}`,
					looseResource,
					"Loose test resource",
					null,
					now,
					now,
				),
			track.db
				.prepare(
					`INSERT INTO oauth_client (
						id, client_id, client_secret, redirect_uris, token_endpoint_auth_method,
						grant_types, response_types, scopes, client_credentials_scopes, created_at, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					`oauth-client-${crypto.randomUUID()}`,
					clientId,
					secretHash,
					JSON.stringify([]),
					"client_secret_post",
					JSON.stringify(["client_credentials"]),
					JSON.stringify([]),
					JSON.stringify(["track:external-read"]),
					JSON.stringify(["track:external-read"]),
					now,
					now,
				),
			track.db
				.prepare(
					"INSERT INTO oauth_client_resource(id,client_id,resource_id,created_at) VALUES(?,?,?,?)",
				)
				.bind(`client-resource-${crypto.randomUUID()}`, clientId, looseResource, now),
		]);

		const issued = await track.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "client_credentials",
				client_id: clientId,
				client_secret: secret,
				scope: "track:external-read",
				resource: looseResource,
			}),
		});
		expect(issued.status).toBe(400);
		expect(await issued.json()).toMatchObject({
			error: "invalid_target",
			error_description: "External read access requires the external MCP resource",
		});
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
				"SELECT tool, workspace_slug FROM external_mcp_audit WHERE client_id = ? AND tool = 'hidden-tool'",
			)
			.bind(provider.client?.client_id ?? "")
			.all<{ tool: string; workspace_slug: string }>();
		expect(rows.results).toHaveLength(1);
		expect(rows.results).toEqual([{ tool: "hidden-tool", workspace_slug: "audit-acme" }]);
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

	it("writes the started audit row before the tool runs", async () => {
		const owner = await signUp("Lena Lifecycle", "lena.lifecycle@example.com");
		const acme = await workspace(owner, "Lifecycle Space", "lifecycle-space");
		const { client } = await connectExternal(owner, acme.id, undefined, "203.0.113.92");
		await track.db
			.prepare(
				`CREATE TRIGGER external_audit_started_test
				AFTER INSERT ON external_mcp_audit
				WHEN NEW.outcome = 'started'
				BEGIN
					UPDATE organization SET name = 'Started before tool' WHERE slug = NEW.workspace_slug;
				END`,
			)
			.run();
		try {
			const listed = await client.callTool({ name: "list_workspaces", arguments: {} });
			expect(listed.structuredContent).toMatchObject({
				workspaces: [{ slug: "lifecycle-space", name: "Started before tool" }],
			});
		} finally {
			await track.db.prepare("DROP TRIGGER external_audit_started_test").run();
		}
		await client.close();
	});

	it("checks pinned membership before hidden or visible calls spend quota", async () => {
		const owner = await signUp("Nora Removed", "nora.removed@example.com");
		const removed = await workspace(owner, "Removed Space", "removed-space");
		const person = await signUp("Reese Removed", "reese.removed@example.com");
		await track.db
			.prepare(
				"INSERT INTO member(id, organization_id, user_id, role, created_at) VALUES(?,?,?,?,?)",
			)
			.bind(`member-${person.id}`, removed.id, person.id, "member", Date.now())
			.run();
		const { client, provider } = await connectExternal(
			person,
			removed.id,
			undefined,
			"203.0.113.91",
		);
		const membership = await track.db
			.prepare("SELECT id, role, created_at FROM member WHERE organization_id = ? AND user_id = ?")
			.bind(removed.id, person.id)
			.first<{ id: string; role: string; created_at: number }>();
		expect(membership).toBeTruthy();
		const removedRefresh = provider.savedTokens?.refresh_token ?? "";
		const removedClientId = provider.client?.client_id ?? "";
		expect(removedRefresh).toBeTruthy();
		await track.db
			.prepare("DELETE FROM member WHERE organization_id = ? AND user_id = ?")
			.bind(removed.id, person.id)
			.run();

		const refreshAfterRemoval = await refreshExternal(removedClientId, removedRefresh);
		expect(refreshAfterRemoval.status).toBe(400);
		expect(await refreshAfterRemoval.json()).toMatchObject({ error: "invalid_grant" });

		const auditsBefore = await track.db
			.prepare(
				"SELECT count(*) AS n FROM external_mcp_audit WHERE workspace_slug = 'removed-space'",
			)
			.first<{ n: number }>()
			.then((row: { n: number } | null) => row?.n ?? 0);
		const hidden = Array.from({ length: 35 }, (_, n) => ({
			jsonrpc: "2.0",
			id: n + 1,
			method: "tools/call",
			params: { name: `removed-hidden-${n}`, arguments: { workspace: "removed-space" } },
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
		// A removed member's token dies at the grant check, so the client stops retrying instead
		// of being refused without cost forever.
		expect(batch.status).toBe(401);
		await expect(client.callTool({ name: "list_workspaces", arguments: {} })).rejects.toThrow();
		// And no refusal audit rows accumulate for calls the token check already turned away.
		const auditsAfter = await track.db
			.prepare(
				"SELECT count(*) AS n FROM external_mcp_audit WHERE workspace_slug = 'removed-space'",
			)
			.first<{ n: number }>()
			.then((row: { n: number } | null) => row?.n ?? 0);
		expect(auditsAfter).toBe(auditsBefore);

		if (!membership) throw new Error("membership row missing");
		await track.db
			.prepare(
				"INSERT INTO member(id, organization_id, user_id, role, created_at) VALUES(?,?,?,?,?)",
			)
			.bind(membership.id, removed.id, person.id, membership.role, membership.created_at)
			.run();
		// If either removed-member path spent the allowance, some of these thirty real calls fail.
		for (let n = 0; n < 30; n++) {
			const call = await client.callTool({
				name: "search_issues",
				arguments: { workspace: "removed-space", limit: 1 },
			});
			expect(call.isError).not.toBe(true);
		}
		await client.close();
	});

	it("keeps the in-handler membership checks authoritative during one batch", async () => {
		const owner = await signUp("Rhea Race", "rhea.race@example.com");
		const raced = await workspace(owner, "Race Space", "race-space");
		const person = await signUp("Sam Race", "sam.race@example.com");
		await track.db
			.prepare(
				"INSERT INTO member(id, organization_id, user_id, role, created_at) VALUES(?,?,?,?,?)",
			)
			.bind(`member-${person.id}`, raced.id, person.id, "member", Date.now())
			.run();
		const { client, provider } = await connectExternal(person, raced.id, undefined, "203.0.113.94");
		const membership = await track.db
			.prepare("SELECT id, role, created_at FROM member WHERE organization_id = ? AND user_id = ?")
			.bind(raced.id, person.id)
			.first<{ id: string; role: string; created_at: number }>();
		if (!membership) throw new Error("membership row missing");

		// The token check runs once for the batch. The first hidden refusal then removes the
		// membership before any tool dispatch, which is exactly the race the in-handler checks close.
		await track.db
			.prepare(
				`CREATE TRIGGER race_member_removal
				AFTER INSERT ON external_mcp_audit
				WHEN NEW.workspace_slug = 'race-space' AND NEW.tool = 'hidden-tool' AND NEW.outcome = 'refused'
				BEGIN
					DELETE FROM member
					WHERE user_id = NEW.user_id
						AND organization_id IN (SELECT id FROM organization WHERE slug = NEW.workspace_slug);
				END`,
			)
			.run();
		try {
			const batch = await track.fetch(`${origin}/mcp/external`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${provider.savedTokens?.access_token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify([
					{
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: { name: "race-hidden-first", arguments: { workspace: "race-space" } },
					},
					{
						jsonrpc: "2.0",
						id: 2,
						method: "tools/call",
						params: { name: "race-hidden-second", arguments: { workspace: "race-space" } },
					},
					{
						jsonrpc: "2.0",
						id: 3,
						method: "tools/call",
						params: { name: "search_issues", arguments: { workspace: "race-space", limit: 1 } },
					},
				]),
			});
			expect(batch.status).toBeLessThan(500);
			await vi.waitFor(
				async () => {
					const rows = await track.db
						.prepare(
							"SELECT outcome FROM external_mcp_audit WHERE workspace_slug = 'race-space' AND tool = 'search_issues'",
						)
						.all<{ outcome: string }>();
					expect(rows.results.length).toBeGreaterThan(0);
				},
				{ timeout: 5_000 },
			);
		} finally {
			await track.db.prepare("DROP TRIGGER race_member_removal").run();
		}

		const visibleAudits = await track.db
			.prepare(
				"SELECT outcome FROM external_mcp_audit WHERE workspace_slug = 'race-space' AND tool = 'search_issues'",
			)
			.all<{ outcome: string }>();
		expect(visibleAudits.results.map((row: { outcome: string }) => row.outcome)).toEqual([
			"refused",
		]);

		await track.db
			.prepare(
				"INSERT INTO member(id, organization_id, user_id, role, created_at) VALUES(?,?,?,?,?)",
			)
			.bind(membership.id, raced.id, person.id, membership.role, membership.created_at)
			.run();
		// Only the first hidden probe may spend the real allowance. If either in-handler
		// membership check is missing, the second hidden probe or the raced visible call spends
		// one more, and one of these twenty-nine calls is rate limited instead.
		for (let n = 0; n < 29; n++) {
			const call = await client.callTool({
				name: "search_issues",
				arguments: { workspace: "race-space", limit: 1 },
			});
			expect(call.isError).not.toBe(true);
		}
		await client.close();
	});

	it("finishes only the audited call's own row", async () => {
		const owner = await signUp("Mia Isolation", "mia.isolation@example.com");
		const acme = await workspace(owner, "Isolation Space", "isolation-space");
		const { client } = await connectExternal(owner, acme.id, undefined, "203.0.113.93");
		// Another worker's call in flight, as a concurrent isolate would hold it.
		await track.db
			.prepare(
				"INSERT INTO external_mcp_audit (id, user_id, client_id, consent_id, workspace_slug, tool, input_hash, outcome, created_at, finished_at) VALUES ('foreign-started', 'someone', 'an-app', 'a-consent', 'isolation-space', 'search_issues', 'foreign-started', 'started', ?1, NULL)",
			)
			.bind(Date.now())
			.run();
		const listed = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(listed.isError).not.toBe(true);
		const foreign = await track.db
			.prepare("SELECT outcome, finished_at FROM external_mcp_audit WHERE id = 'foreign-started'")
			.first<{ outcome: string; finished_at: number | null }>();
		expect(foreign?.outcome).toBe("started");
		expect(foreign?.finished_at).toBeNull();
		await client.close();
	});

	it("never overwrites an audit row that already reached its terminal state", async () => {
		const owner = await signUp("Ola Terminal", "ola.terminal@example.com");
		const acme = await workspace(owner, "Terminal Space", "terminal-space");
		const { client } = await connectExternal(owner, acme.id, undefined, "203.0.113.95");
		// The row reaches its terminal state while the call is still running, as it does when two
		// paths finish it at once. The call's own write must not replace what landed first.
		await track.db
			.prepare(
				`CREATE TRIGGER test_audit_finish_first
				AFTER INSERT ON external_mcp_audit
				WHEN NEW.outcome = 'started'
				BEGIN
					UPDATE external_mcp_audit SET outcome = 'refused', finished_at = NEW.created_at WHERE id = NEW.id;
				END`,
			)
			.run();
		try {
			const listed = await client.callTool({ name: "list_workspaces", arguments: {} });
			expect(listed.isError).not.toBe(true);
			const row = await track.db
				.prepare(
					"SELECT outcome FROM external_mcp_audit WHERE workspace_slug = 'terminal-space' ORDER BY created_at DESC LIMIT 1",
				)
				.first<{ outcome: string }>();
			expect(row?.outcome).toBe("refused");
		} finally {
			await track.db.prepare("DROP TRIGGER test_audit_finish_first").run();
		}
		await client.close();
	});

	it("writes a refusal audit in one row and one write", async () => {
		const owner = await signUp("Nia Onestep", "nia.onestep@example.com");
		const acme = await workspace(owner, "Onestep Space", "onestep-space");
		const { provider } = await connectExternal(owner, acme.id, undefined, "203.0.113.94");
		await track.db.prepare("CREATE TABLE test_audit_updates (id TEXT)").run();
		await track.db
			.prepare(
				`CREATE TRIGGER test_audit_update_count
				AFTER UPDATE ON external_mcp_audit
				BEGIN
					INSERT INTO test_audit_updates VALUES (NEW.id);
				END`,
			)
			.run();
		try {
			const hidden = [
				{
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "unregistered-tool", arguments: { workspace: "onestep-space" } },
				},
			];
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
			// A refusal is terminal when it is written: no second write ever touches its row, so a
			// crash can no longer leave one looking dispatched.
			const updates = await track.db
				.prepare("SELECT count(*) AS n FROM test_audit_updates")
				.first<{ n: number }>();
			expect(updates?.n).toBe(0);
			const refusal = await track.db
				.prepare(
					"SELECT outcome, created_at, finished_at FROM external_mcp_audit WHERE workspace_slug = 'onestep-space' AND tool = 'hidden-tool'",
				)
				.first<{ outcome: string; created_at: number; finished_at: number | null }>();
			expect(refusal?.outcome).toBe("refused");
			expect(refusal?.finished_at).toBe(refusal?.created_at);
		} finally {
			await track.db.prepare("DROP TRIGGER test_audit_update_count").run();
			await track.db.prepare("DROP TABLE test_audit_updates").run();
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
				"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND tool = 'hidden-tool'",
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
		const probeHash = canonicalInputHash({ workspace: "rate-other", limit: 1 });
		const workspaceRows = async (clientId: string) =>
			track.db
				.prepare(
					"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND outcome = 'refused' AND workspace_slug = 'rate-limited' AND input_hash = ?",
				)
				.bind(clientId, probeHash)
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
				"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND user_id = ? AND outcome = 'refused' AND workspace_slug = 'rate-limited' AND input_hash = ?",
			)
			.bind(provider.client?.client_id ?? "", member.id, probeHash)
			.first<{ n: number }>();
		expect(memberRows?.n).toBe(1);
		await shared.client.close();
		await client.close();
	});
});
