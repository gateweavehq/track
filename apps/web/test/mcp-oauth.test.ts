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

// An AI agent connecting to Track from scratch, against the built Worker in workerd: discovery,
// dynamic client registration, sign-in, consent, the PKCE code exchange and tool calls. Unit
// tests stub each piece; this is what caught nothing when MCP failed in production (TRK-1).

const origin = "https://track.test";
// Never called: the test reads the code from where consent sends the browser.
const redirectUrl = "http://127.0.0.1:47199/callback";

let track: Awaited<ReturnType<typeof startTrack>>;

beforeAll(async () => {
	track = await startTrack(origin);
});

afterAll(async () => {
	await track?.dispose();
});

/** Calls Better Auth as a browser on Track's own pages would. */
async function authApi(path: string, cookie: string | null, body: object, fetch = track.fetch) {
	const response = await fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin,
			...(cookie && { cookie }),
		},
		body: JSON.stringify(body),
	});
	if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
	return response;
}

async function signUp(email: string, fetch = track.fetch) {
	const response = await authApi(
		"/sign-up/email",
		null,
		{
			name: "Maya Chen",
			email,
			password: "a-long-test-password",
		},
		fetch,
	);
	return response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(";")[0])
		.join("; ");
}

/** An MCP client's OAuth state, kept in memory. */
class MemoryProvider implements OAuthClientProvider {
	client: OAuthClientInformationMixed | undefined;
	savedTokens: OAuthTokens | undefined;
	verifier = "";
	authorizationUrl: URL | undefined;

	constructor(readonly clientMetadataUrl?: string) {}

	get redirectUrl() {
		return redirectUrl;
	}
	get clientMetadata() {
		return {
			client_name: "Track integration test",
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

describe("Client ID Metadata Documents", () => {
	it("signs in through the trusted transport and preserves the grant when discovery is off", async () => {
		const metadataId = "https://client.example.com/track-metadata.json";
		const provider = new MemoryProvider(metadataId);
		const metadataRequests: string[] = [];
		const pilot = await startTrack(origin, {
			isolates: 2,
			isolateVars: [{ MCP_CIMD_CLIENT_IDS: metadataId, MCP_CIMD_ADVERTISE: "1" }, {}],
			async clientMetadataTransport(request) {
				metadataRequests.push(request.url);
				expect(request.url).toBe(metadataId);
				expect(request.method).toBe("GET");
				expect(request.headers.has("cookie")).toBe(false);
				expect(request.headers.has("authorization")).toBe(false);
				return Response.json({
					...provider.clientMetadata,
					client_id: metadataId,
					application_type: "native",
					redirect_uris: ["http://127.0.0.1/callback"],
				});
			},
		});
		try {
			const issuerMetadata = `${origin}/.well-known/oauth-authorization-server/api/auth`;
			const enabled = await pilot.fetch(issuerMetadata);
			expect(enabled.status, "enabled issuer discovery").toBe(200);
			expect(await enabled.json()).toMatchObject({
				client_id_metadata_document_supported: true,
				registration_endpoint: expect.any(String),
				code_challenge_methods_supported: ["S256"],
			});
			const disabled = await pilot.fetchIn(1, issuerMetadata);
			expect(disabled.status, "rollback issuer discovery").toBe(200);
			const disabledMetadata = await disabled.json();
			expect(disabledMetadata).not.toHaveProperty("client_id_metadata_document_supported");
			expect(disabledMetadata).toHaveProperty("registration_endpoint", expect.any(String));

			const cookie = await signUp("cimd@example.com", pilot.fetch);
			await authApi("/organization/create", cookie, { name: "Pilot", slug: "pilot" }, pilot.fetch);
			const client = new Client({ name: "track-cimd-test", version: "1.0.0" });
			const transport = (fetch = pilot.fetch) =>
				new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
					authProvider: provider,
					fetch,
				});
			await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
			const authorize = provider.authorizationUrl;
			if (!authorize) throw new Error("The client was never sent to authorize");
			expect(authorize.searchParams.get("client_id")).toBe(metadataId);
			expect(authorize.searchParams.get("resource")).toBe(`${origin}/mcp`);
			authorize.searchParams.set("scope", "track offline_access");
			const unconfigured = new URL(authorize);
			unconfigured.searchParams.set("client_id", "https://client.example.com/another.json");
			const refused = await pilot.fetch(unconfigured, {
				headers: { cookie, accept: "application/json" },
			});
			const failure = new URL(((await refused.json()) as { url: string }).url, origin);
			expect(failure.origin).toBe(origin);
			expect(failure.searchParams.get("error")).toBe("invalid_client");
			expect(metadataRequests).toHaveLength(0);

			const toConsent = await pilot.fetch(authorize, {
				headers: { cookie, accept: "application/json" },
			});
			expect(toConsent.status, "metadata client authorization").toBe(200);
			const consent = new URL(((await toConsent.json()) as { url: string }).url, origin);
			expect(consent.pathname).toBe("/oauth/consent");
			const consentPage = await pilot.fetch(consent, { headers: { cookie } });
			expect(await consentPage.text()).toMatch(/<span[^>]*>client\.example\.com<\/span>/);
			const decision = await authApi(
				"/oauth2/consent",
				cookie,
				{ accept: true, oauth_query: consent.search.slice(1) },
				pilot.fetch,
			);
			const callback = new URL(((await decision.json()) as { url: string }).url);
			expect(`${callback.origin}${callback.pathname}`).toBe(redirectUrl);
			await transport().finishAuth(callback.searchParams);
			const refreshToken = provider.savedTokens?.refresh_token;
			if (!refreshToken) throw new Error("A refresh token was not issued");
			expect(metadataRequests.length).toBeGreaterThan(0);
			const requestCount = metadataRequests.length;

			const rollbackFetch: typeof pilot.fetch = (input, init) => pilot.fetchIn(1, input, init);
			const refreshed = await rollbackFetch(`${origin}/api/auth/oauth2/token`, {
				method: "POST",
				body: new URLSearchParams({
					grant_type: "refresh_token",
					refresh_token: refreshToken,
					client_id: metadataId,
					resource: `${origin}/mcp`,
				}),
			});
			expect(refreshed.status).toBe(200);
			provider.saveTokens((await refreshed.json()) as OAuthTokens);
			await client.connect(transport(rollbackFetch));
			expect(
				(await client.callTool({ name: "list_workspaces", arguments: {} })).structuredContent,
			).toEqual({ workspaces: [{ slug: "pilot", name: "Pilot", role: "owner" }] });
			await client.close();
			expect(metadataRequests).toHaveLength(requestCount);
		} finally {
			await pilot.dispose();
		}
	});
});

describe("MCP over OAuth, in the Workers runtime", () => {
	it("connects an agent from scratch and lets it work as the person who approved it", async () => {
		const cookie = await signUp("maya@example.com");
		await authApi("/organization/create", cookie, { name: "Acme", slug: "acme" });

		const provider = new MemoryProvider("https://client.example.com/track-metadata.json");
		const transport = () =>
			new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
				authProvider: provider,
				fetch: track.fetch,
			});

		// Without a token, the agent is sent to authorize, after registering itself.
		const client = new Client({ name: "track-test", version: "1.0.0" });
		await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
		expect(provider.client?.client_id).toBeTruthy();
		expect(provider.client?.client_id).not.toBe(provider.clientMetadataUrl);
		const authorize = provider.authorizationUrl;
		if (!authorize) throw new Error("The agent was never sent to authorize");
		expect(authorize.searchParams.get("resource")).toBe(`${origin}/mcp`);

		// Signed in, the person lands on the consent page and allows the agent. The test asks for
		// JSON, so Better Auth answers with where to go next, as it does for its own client,
		// instead of redirecting.
		const toConsent = await track.fetch(authorize, {
			headers: { cookie, accept: "application/json" },
		});
		const consent = new URL(((await toConsent.json()) as { url: string }).url, origin);
		expect(consent.pathname).toBe("/oauth/consent");
		const decision = await authApi("/oauth2/consent", cookie, {
			accept: true,
			oauth_query: consent.search.slice(1),
		});
		const callback = new URL(((await decision.json()) as { url: string }).url);
		expect(`${callback.origin}${callback.pathname}`).toBe(redirectUrl);

		// The agent redeems the code with its PKCE verifier and calls tools with the token.
		await transport().finishAuth(callback.searchParams);
		expect(provider.savedTokens?.scope).toContain("track");
		await client.connect(transport());

		const workspaces = await client.callTool({ name: "list_workspaces", arguments: {} });
		const workspace = await client.callTool({
			name: "get_workspace",
			arguments: { workspace: "acme" },
		});
		const other = await client.callTool({
			name: "get_workspace",
			arguments: { workspace: "someone-elses" },
		});
		await client.close();

		expect(workspaces.structuredContent).toEqual({
			workspaces: [{ slug: "acme", name: "Acme", role: "owner" }],
		});
		// Read from the workspace's Durable Object, which the gateway reached over RPC.
		expect(workspace.structuredContent).toMatchObject({
			teams: [],
			members: [{ name: "Maya Chen", email: "maya@example.com", role: "owner" }],
		});
		expect(other.isError).toBe(true);
		expect(track.outbound).toEqual([]);
	});

	it("answers a bad token with a challenge, not an error", async () => {
		const response = await track.fetch(`${origin}/mcp`, {
			method: "POST",
			headers: {
				authorization: "Bearer not.a.token",
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});

		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
		expect(track.outbound).toEqual([]);
	});
});
