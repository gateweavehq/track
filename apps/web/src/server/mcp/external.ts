import { createHash } from "node:crypto";
import { uuidv7 } from "@gateweave/track-sync-client";
import type { Directory } from "@gateweave/track-sync-server";
import { type CallToolResult, createMcpHandler } from "@modelcontextprotocol/server";
import { createDpopReplayStore, DPOP_SIGNING_ALGORITHMS } from "better-auth/oauth2";
import { and, eq } from "drizzle-orm";
import type { JWTPayload } from "jose";
import { db, externalMcpResource, getAuth } from "../auth";
import { EXTERNAL_MCP_SCOPE } from "../auth/config";
import { hasConsent } from "../auth/grants";
import { readText } from "../body";
import { schema } from "../db";
import type { UploadAsker } from "../files";
import { allowExternalMcpCall, allowExternalMcpRefusalAudit } from "../rate-limit";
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
		dpop_signing_alg_values_supported: [...DPOP_SIGNING_ALGORITHMS],
		dpop_bound_access_tokens_required: false,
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
				observeExternalTool(userId, authInfo.clientId ?? "", consentId, pinned, name, input, call),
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
					stillGranted: async ({ sub, consent_id: consentId }) => {
						if (typeof sub !== "string" || typeof consentId !== "string") return false;
						if (!(await hasConsent(db, sub, consentId, EXTERNAL_MCP_SCOPE))) return false;
						// A removed member's token dies here with a 401, so their client stops instead
						// of retrying into refusals forever.
						const pinned = await pinnedWorkspace(sub, consentId);
						return pinned !== null && (await isWorkspaceMember(sub, pinned.workspaceId));
					},
				},
				serve,
			);
		}
		return handler(request);
	};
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
		audited += 1;
		const auditInput = {
			userId,
			clientId,
			consentId,
			workspaceSlug: pinned.slug,
			tool: auditToolName(params.name),
			input,
		};
		// Membership is the admission decision for every hidden call too. A former member must
		// not spend either allowance before the call is refused.
		if (!(await isWorkspaceMember(userId, pinned.workspaceId))) {
			if (await allowExternalMcpRefusalAudit(clientId, userId, pinned.slug, "hidden-tool"))
				await recordRefusedAudit(auditInput);
			else console.info("external MCP refusal audit suppressed", { kind: "hidden-tool" });
			continue;
		}
		// Hidden calls from a current member are refused either way; consume quota first, then
		// write at most the bounded refusal audit.
		await allowExternalMcpCall(clientId, userId, pinned.slug);
		if (!(await allowExternalMcpRefusalAudit(clientId, userId, pinned.slug, "hidden-tool"))) {
			console.info("external MCP refusal audit suppressed", { kind: "hidden-tool" });
			continue;
		}
		await recordRefusedAudit(auditInput);
	}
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

/** The pinned workspace still counts only while the token's person is in it. */
async function isWorkspaceMember(userId: string, workspaceId: string): Promise<boolean> {
	const membership = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(and(eq(schema.member.organizationId, workspaceId), eq(schema.member.userId, userId)))
		.get();
	return membership !== undefined;
}

type ExternalAuditTool = "list_workspaces" | "search_issues" | "get_issue" | "hidden-tool";

/** Audit rows use a fixed category; an unregistered name is evidence, not a category. */
function auditToolName(name: string): ExternalAuditTool {
	return name === "list_workspaces" || name === "search_issues" || name === "get_issue"
		? name
		: "hidden-tool";
}

type ExternalAuditInput = {
	userId: string;
	clientId: string;
	consentId: string;
	workspaceSlug: string;
	tool: ExternalAuditTool;
	input: unknown;
};

type AuditOutcome = "success" | "error" | "refused";

async function startAudit(input: ExternalAuditInput): Promise<string> {
	const id = uuidv7();
	await db
		.insert(schema.externalMcpAudit)
		.values({
			id,
			userId: input.userId,
			clientId: input.clientId,
			consentId: input.consentId,
			workspaceSlug: input.workspaceSlug,
			tool: input.tool,
			inputHash: await sha256(stableJson(input.input)),
			outcome: "started",
			createdAt: Date.now(),
			finishedAt: null,
		})
		.run();
	return id;
}

async function finishAudit(id: string, outcome: AuditOutcome): Promise<void> {
	// Only a row still in flight may finish: a terminal write never overwrites one that landed
	// first, and never touches another call's row.
	await db
		.update(schema.externalMcpAudit)
		.set({ outcome, finishedAt: Date.now() })
		.where(and(eq(schema.externalMcpAudit.id, id), eq(schema.externalMcpAudit.outcome, "started")))
		.run();
}

/** A call refused before dispatch is audited in one row and one write: a crash between two
 * writes would otherwise leave a refusal looking dispatched. */
async function recordRefusedAudit(input: ExternalAuditInput): Promise<void> {
	const now = Date.now();
	await db
		.insert(schema.externalMcpAudit)
		.values({
			id: uuidv7(),
			userId: input.userId,
			clientId: input.clientId,
			consentId: input.consentId,
			workspaceSlug: input.workspaceSlug,
			tool: input.tool,
			inputHash: await sha256(stableJson(input.input)),
			outcome: "refused",
			createdAt: now,
			finishedAt: now,
		})
		.run();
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
	pinned: { workspaceId: string; slug: string },
	name: string,
	input: unknown,
	call: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
	const workspaceSlug = workspaceOf(input);
	const auditInput = {
		userId,
		clientId,
		consentId,
		workspaceSlug: pinned.slug,
		tool: auditToolName(name),
		input,
	};
	const workspaceRefusal = (): CallToolResult => ({
		content: [
			{ type: "text", text: "Workspace not found or not approved for this external MCP grant." },
		],
		isError: true as const,
	});

	// Membership is checked on every call before either allowance moves. A valid consent for a
	// workspace the person has since left does not buy quota consumption or a tool dispatch.
	if (!(await isWorkspaceMember(userId, pinned.workspaceId))) {
		if (await allowExternalMcpRefusalAudit(clientId, userId, pinned.slug, "workspace"))
			await recordRefusedAudit(auditInput);
		else console.info("external MCP refusal audit suppressed", { kind: "workspace" });
		return workspaceRefusal();
	}

	// A workspace the grant is not pinned to is refused before the quota check: the refusal is
	// deterministic, so an exhausted allowance must not mask it as a rate-limit refusal.
	if (workspaceSlug && workspaceSlug !== pinned.slug) {
		// A cross-workspace probe still costs the caller their request allowance — the allowance
		// for real calls, since the probe itself is never throttled; the refusal audit is independent.
		await allowExternalMcpCall(clientId, userId, pinned.slug);
		if (await allowExternalMcpRefusalAudit(clientId, userId, pinned.slug, "workspace"))
			await recordRefusedAudit(auditInput);
		else console.info("external MCP refusal audit suppressed", { kind: "workspace" });
		return workspaceRefusal();
	}
	if (!(await allowExternalMcpCall(clientId, userId, pinned.slug))) {
		if (await allowExternalMcpRefusalAudit(clientId, userId, pinned.slug, "rate-limit"))
			await recordRefusedAudit(auditInput);
		else console.info("external MCP refusal audit suppressed", { kind: "rate-limit" });
		return {
			content: [{ type: "text", text: "Rate limit exceeded for this external MCP client." }],
			isError: true,
		};
	}

	const auditId = await startAudit(auditInput);
	let result: CallToolResult;
	try {
		result = await call();
	} catch (error) {
		await finishAudit(auditId, "error");
		throw error;
	}
	// Outside the tool call's try: if this write throws after D1 saved it, no catch may turn
	// the saved success into an error.
	await finishAudit(auditId, result.isError ? "error" : "success");
	return result;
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
