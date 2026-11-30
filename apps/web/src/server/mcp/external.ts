import { createHash } from "node:crypto";
import { uuidv7 } from "@gateweave/track-sync-client";
import type { Directory } from "@gateweave/track-sync-server";
import { type CallToolResult, createMcpHandler } from "@modelcontextprotocol/server";
import { createDpopReplayStore } from "better-auth/oauth2";
import { and, eq } from "drizzle-orm";
import type { JWTPayload } from "jose";
import { db, externalMcpResource, getAuth } from "../auth";
import { EXTERNAL_MCP_SCOPE, MCP_SCOPE } from "../auth/config";
import { hasConsent } from "../auth/grants";
import { readText } from "../body";
import { schema } from "../db";
import type { UploadAsker } from "../files";
import { allowExternalMcpCall } from "../rate-limit";
import { accessFor } from "./index";
import { protectResource } from "./protect";
import { createTrackServer, type TrackAccess, type WorkspaceAccess } from "./tools";

const EXTERNAL_MCP_PATH = "/mcp/external";
const EXTERNAL_REQUEST_BYTES = 1024 * 1024;
const EXTERNAL_BATCH_AUDITS = 10;
const EXTERNAL_TOOL_NAMES = new Set(["list_workspaces", "search_issues", "get_issue"]);

export function isExternalMcpRequest(url: URL): boolean {
	return url.pathname === EXTERNAL_MCP_PATH;
}

/** Metadata for the façade, which Better Auth's single-resource MCP plugin cannot serve. */
export function externalMcpMetadata(request: Request): Response | null {
	if (!externalMcpResource) return null;
	const url = new URL(request.url);
	if (url.pathname !== "/.well-known/oauth-protected-resource/mcp/external") return null;
	const issuer = new URL(externalMcpResource).origin;
	return Response.json({
		resource: externalMcpResource,
		authorization_servers: [`${issuer}/api/auth`],
		bearer_methods_supported: ["header"],
		scopes_supported: [EXTERNAL_MCP_SCOPE],
	});
}

/** Read-only MCP for outside AI clients. Agent keys, machine tokens and cookies never apply. */
export function handleExternalMcpRequest(request: Request): Promise<Response> | Response {
	if (!externalMcpResource || !protectedExternalHandler) {
		return Response.json({ error: "Not found" }, { status: 404 });
	}
	return protectedExternalHandler(request);
}

const protectedExternalHandler = externalMcpResource ? protectExternal(externalMcpResource) : null;

function protectExternal(resource: string) {
	const origin = new URL(resource).origin;
	const mcpHandler = createMcpHandler(async ({ authInfo }) => {
		const userId = authInfo?.extra?.userId;
		const consentId = authInfo?.extra?.consentId;
		if (typeof userId !== "string" || typeof consentId !== "string" || !authInfo?.clientId) {
			throw new Error("External MCP request without verified credentials");
		}
		const asker = async (): Promise<UploadAsker> => ({
			kind: "grant",
			id: consentId,
			credentialExpires: typeof authInfo.expiresAt === "number" ? authInfo.expiresAt : 0,
		});
		const pinned = await pinnedWorkspace(userId, consentId);
		if (!pinned) throw new Error("External MCP approval without a workspace");
		const access = externalAccess(accessFor(userId, authInfo.clientId, origin, pinned, asker));
		return createTrackServer(access, {
			readToolNames: EXTERNAL_TOOL_NAMES,
			includePrompts: false,
			observeTool: (name, input, call) =>
				observeExternalTool(
					userId,
					authInfo.clientId ?? "",
					consentId,
					pinned.slug,
					name,
					input,
					call,
				),
		});
	});

	const serve = async (request: Request, claims: JWTPayload) => {
		const clientId = typeof claims.azp === "string" ? claims.azp : claims.client_id;
		let mcpRequest = request;
		if (request.method === "POST") {
			const raw = await readText(request, EXTERNAL_REQUEST_BYTES, true);
			if (raw === null) {
				return Response.json(
					{
						jsonrpc: "2.0",
						error: { code: -32000, message: "External MCP request is too large" },
						id: null,
					},
					{ status: 413 },
				);
			}
			if (
				typeof claims.sub === "string" &&
				typeof claims.consent_id === "string" &&
				typeof clientId === "string"
			) {
				await auditUnregisteredTools(raw, claims.sub, clientId, claims.consent_id);
			}
			mcpRequest = new Request(request, { body: raw });
		}
		return mcpHandler.fetch(mcpRequest, {
			authInfo: {
				token: request.headers.get("Authorization")?.replace(/^\S+\s+/, "") ?? "",
				clientId: typeof clientId === "string" ? clientId : "",
				scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
				expiresAt: claims.exp,
				resource: new URL(resource),
				extra: { userId: claims.sub, consentId: claims.consent_id },
			},
		});
	};

	let handler: ((request: Request) => Promise<Response>) | undefined;
	return async (request: Request) => {
		if (!handler) {
			const { baseURL, internalAdapter } = await getAuth().$context;
			handler = protectResource(
				{
					issuer: baseURL,
					resource,
					requiredScopes: [EXTERNAL_MCP_SCOPE],
					challengeScopes: [EXTERNAL_MCP_SCOPE, "offline_access"],
					jwks: () => getAuth().api.getJwks(),
					dpopReplayStore: createDpopReplayStore(internalAdapter),
					stillGranted: ({ sub, consent_id: consentId }) =>
						typeof sub === "string" && typeof consentId === "string"
							? hasConsent(db, sub, consentId, EXTERNAL_MCP_SCOPE)
							: Promise.resolve(false),
				},
				serve,
			);
		}
		return handler(request);
	};
}

/** Authorization parameters whether Better Auth is called as a GET or as a form POST. */
async function authorizationParameters(request: Request): Promise<URLSearchParams> {
	const merged = new URLSearchParams(new URL(request.url).search);
	if (request.method !== "POST") return merged;
	const type = request.headers.get("content-type") ?? "";
	if (!type.startsWith("application/x-www-form-urlencoded")) return merged;
	const raw = await readText(request.clone() as Request, 64 * 1024, true);
	if (!raw) return merged;
	const body = new URLSearchParams(raw);
	for (const [key, value] of body) merged.append(key, value);
	return merged;
}

/** Refused tool names never reach a registered handler, so their abuse is audited here. */
async function auditUnregisteredTools(
	text: string,
	userId: string,
	clientId: string,
	consentId: string,
): Promise<void> {
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return;
	}
	const pinned = await pinnedWorkspace(userId, consentId);
	if (!pinned) return;
	const messages = Array.isArray(body) ? body : [body];
	let audited = 0;
	for (const message of messages) {
		if (audited >= EXTERNAL_BATCH_AUDITS) return;
		if (typeof message !== "object" || message === null) continue;
		const call = message as { method?: unknown; params?: unknown };
		if (call.method !== "tools/call" || typeof call.params !== "object" || call.params === null) {
			continue;
		}
		const params = call.params as { name?: unknown; arguments?: unknown };
		if (typeof params.name !== "string" || EXTERNAL_TOOL_NAMES.has(params.name)) continue;
		const input =
			typeof params.arguments === "object" && params.arguments !== null ? params.arguments : {};
		const workspaceSlug = workspaceOf(input);
		if (!(await allowExternalMcpCall(clientId, userId, pinned.slug))) return;
		audited += 1;
		const now = Date.now();
		await db
			.insert(schema.externalMcpAudit)
			.values({
				id: uuidv7(),
				userId,
				clientId,
				consentId,
				workspaceSlug: workspaceSlug?.slice(0, 128) ?? null,
				tool: params.name.slice(0, 128),
				inputHash: await sha256(stableJson(input)),
				outcome: "refused",
				createdAt: now,
				finishedAt: now,
			})
			.run();
	}
}

/** Better Auth's adapter stores some JSON columns doubly encoded in D1. */
function redirectUriList(value: unknown): string[] {
	let parsed = value;
	for (let n = 0; n < 2; n++) {
		if (Array.isArray(parsed))
			return parsed.filter((each): each is string => typeof each === "string");
		if (typeof parsed !== "string") return [];
		try {
			parsed = JSON.parse(parsed);
		} catch {
			return [];
		}
	}
	return Array.isArray(parsed)
		? parsed.filter((each): each is string => typeof each === "string")
		: [];
}

/** Refuses an authorization that mixes the external boundary with operator access or another resource. */
export async function externalAuthorizationRefusal(request: Request): Promise<Response | null> {
	if (!externalMcpResource) return null;
	const url = new URL(request.url);
	if (url.pathname !== "/api/auth/oauth2/authorize") return null;
	const parameters = await authorizationParameters(request);
	const scopes = new Set((parameters.get("scope") ?? "").split(/\s+/).filter(Boolean));
	const resources = parameters.getAll("resource");
	const externalRequested = scopes.has(EXTERNAL_MCP_SCOPE);
	const mixedScope = externalRequested && scopes.has(MCP_SCOPE);
	const wrongResource =
		externalRequested && (resources.length !== 1 || resources[0] !== externalMcpResource);
	const externalWithoutScope =
		!externalRequested &&
		externalMcpResource !== undefined &&
		resources.includes(externalMcpResource);
	if (!mixedScope && !wrongResource && !externalWithoutScope) return null;
	const redirect = parameters.get("redirect_uri");
	const clientId = parameters.get("client_id");
	const client = clientId
		? await db
				.select({ redirectUris: schema.oauthClient.redirectUris })
				.from(schema.oauthClient)
				.where(eq(schema.oauthClient.clientId, clientId))
				.get()
		: null;
	const registered = redirectUriList(client?.redirectUris);
	if (!redirect || !registered.includes(redirect)) {
		return Response.json(
			{
				error: "invalid_scope",
				error_description: "External read access cannot be combined with other resources",
			},
			{ status: 400 },
		);
	}
	const target = new URL(redirect);
	target.searchParams.set("error", "invalid_scope");
	target.searchParams.set(
		"error_description",
		"External read access cannot be combined with other resources",
	);
	const state = parameters.get("state");
	if (state) target.searchParams.set("state", state);
	return Response.redirect(target.href, 302);
}

/** The one workspace this exact external approval was given for. */
async function pinnedWorkspace(
	userId: string,
	consentId: string,
): Promise<{ workspaceId: string; slug: string } | null> {
	const consent = await db
		.select({ referenceId: schema.oauthConsent.referenceId })
		.from(schema.oauthConsent)
		.where(and(eq(schema.oauthConsent.id, consentId), eq(schema.oauthConsent.userId, userId)))
		.get();
	if (!consent?.referenceId) return null;
	const workspace = await db
		.select({ id: schema.organization.id, slug: schema.organization.slug })
		.from(schema.organization)
		.where(eq(schema.organization.id, consent.referenceId))
		.get();
	return workspace ? { workspaceId: workspace.id, slug: workspace.slug } : null;
}

/** The façade's narrower read surface: no workspace directory, and member emails pseudonymized. */
function externalAccess(access: TrackAccess): TrackAccess {
	return {
		...access,
		readOnly: { scope: EXTERNAL_MCP_SCOPE },
		async workspace(slug) {
			const workspace = await access.workspace(slug);
			return workspace ? externalWorkspace(workspace) : null;
		},
	};
}

function externalWorkspace(workspace: WorkspaceAccess): WorkspaceAccess {
	return {
		...workspace,
		directory: async () => redactDirectory(await workspace.directory()),
	};
}

function redactDirectory(directory: Directory): Directory {
	return {
		...directory,
		members: directory.members.map((member) => ({
			...member,
			email: `member-${createHash("sha256").update(member.id).digest("hex").slice(0, 12)}@redacted.invalid`,
		})),
	};
}

async function observeExternalTool(
	userId: string,
	clientId: string,
	consentId: string,
	pinnedSlug: string,
	name: string,
	input: unknown,
	call: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
	const workspaceSlug = workspaceOf(input);
	const id = uuidv7();
	const inputHash = await sha256(stableJson(input));
	const start = Date.now();
	const audit = (outcome: "success" | "error" | "refused") =>
		db
			.insert(schema.externalMcpAudit)
			.values({
				id,
				userId,
				clientId,
				consentId,
				workspaceSlug: workspaceSlug?.slice(0, 128) ?? null,
				tool: name.slice(0, 128),
				inputHash,
				outcome,
				createdAt: start,
				finishedAt: Date.now(),
			})
			.run();

	if (!(await allowExternalMcpCall(clientId, userId, pinnedSlug))) {
		await audit("refused");
		return {
			content: [{ type: "text", text: "Rate limit exceeded for this external MCP client." }],
			isError: true,
		};
	}
	if (workspaceSlug && workspaceSlug !== pinnedSlug) {
		await audit("refused");
		return {
			content: [
				{ type: "text", text: "Workspace not found or not approved for this external MCP grant." },
			],
			isError: true,
		};
	}
	try {
		const result = await call();
		await audit(result.isError ? "error" : "success");
		return result;
	} catch (error) {
		await audit("error");
		throw error;
	}
}

function workspaceOf(input: unknown): string | null {
	if (typeof input !== "object" || input === null) return null;
	const workspace = (input as { workspace?: unknown }).workspace;
	return typeof workspace === "string" ? workspace : null;
}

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

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
