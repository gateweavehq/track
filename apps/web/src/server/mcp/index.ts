import { env, waitUntil } from "cloudflare:workers";
import type { MutationInput } from "@gateweave/track-protocol";
import { uuidv7 } from "@gateweave/track-sync-client";
import type { IssueQuery } from "@gateweave/track-sync-server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createDpopReplayStore, DPOP_SIGNING_ALGORITHMS } from "better-auth/oauth2";
import type { JWTPayload } from "jose";
import * as v from "valibot";
import { db, externalMcpResource, getAuth, idIssuer, mcpResource } from "../auth";
import { findAgentByKey, isAgentKey } from "../auth/agents";
import { MCP_SCOPE } from "../auth/config";
import { hasConsent } from "../auth/grants";
import { readText } from "../body";
import { downloadAddress, type UploadAsker, uploadAddress } from "../files";
import { asMember, findMembership, listWorkspaces, workspaceStub } from "../workspaces";
import { figuresFor } from "./figures";
import {
	MACHINE_READ_SCOPE,
	MachineKeysUnavailable,
	type MachineWorkspace,
	MissingReadScope,
	machineRowsSchema,
	machineWorkspaces,
	saysMachineIssuer,
	verifyMachineToken,
} from "./machine";
import { protectResource } from "./protect";
import { redactDirectory } from "./redact";
import { agentRunGroup } from "./run-group";
import { limitToTeams } from "./team-limit";
import {
	createTrackServer,
	type TrackAccess,
	type WorkspaceAccess,
	WRITE_TOOL_NAMES,
} from "./tools";

const MCP_PATH = "/mcp";
const MACHINE_REQUEST_BYTES = 1024 * 1024;

/** Metadata for the operator MCP endpoint, scoped so clients do not copy the external scope here. */
export function mcpProtectedMetadata(request: Request): Response | null {
	// Without the second resource, Better Auth's generated document already has exactly this scope.
	if (!mcpResource || !externalMcpResource) return null;
	const url = new URL(request.url);
	if (
		![
			"/.well-known/oauth-protected-resource",
			"/.well-known/oauth-protected-resource/mcp",
		].includes(url.pathname)
	)
		return null;
	const issuer = new URL(mcpResource).origin;
	return Response.json({
		resource: mcpResource,
		authorization_servers: [`${issuer}/api/auth`],
		bearer_methods_supported: ["header"],
		dpop_signing_alg_values_supported: [...DPOP_SIGNING_ALGORITHMS],
		dpop_bound_access_tokens_required: false,
		scopes_supported: [MCP_SCOPE],
	});
}

export function isMcpRequest(url: URL): boolean {
	return url.pathname === MCP_PATH;
}

/**
 * Gateway for AI agents. Like the sync gateway, it is the only way to a workspace's Durable
 * Object: every tool call resolves the workspace to the caller's membership in D1 first.
 *
 * People's agents authenticate with an OAuth access token issued by Track's own authorization
 * server (Better Auth's MCP plugin), bound to this endpoint and scoped to `track`, and act as the
 * person who approved them. Agent members authenticate with their key and act as themselves, in
 * their one workspace. Session cookies are never accepted here, so a web page cannot make a
 * signed-in browser call it.
 */
export function handleMcpRequest(request: Request): Promise<Response> | Response {
	if (!protectedHandler) return Response.json({ error: "Not found" }, { status: 404 });
	return protectedHandler(request);
}

const protectedHandler = mcpResource ? protect(mcpResource) : null;

function protect(resource: string) {
	const origin = new URL(resource).origin;
	const figures = figuresFor(env, waitUntil);
	const mcpHandler = createMcpHandler(async ({ authInfo }) => {
		const machineClientId = authInfo?.extra?.machineClientId;
		if (typeof machineClientId === "string") {
			const rows = v.parse(
				machineRowsSchema,
				JSON.parse(
					typeof authInfo?.extra?.machineRows === "string" ? authInfo.extra.machineRows : "[]",
				),
			);
			if (rows.length === 0) throw new Error("Machine client is not allowed in any workspace");
			return createTrackServer(machineAccessFor(machineClientId, rows, origin), { figures });
		}
		const userId = authInfo?.extra?.userId;
		// protectResource only lets verified tokens through, and they always carry both, as do
		// agent keys once found.
		if (typeof userId !== "string" || !authInfo?.clientId) {
			throw new Error("MCP request without verified credentials");
		}
		const { workspaceId, slug, keyId, undoGroup } = authInfo.extra ?? {};
		const teamIds = authInfo.extra?.teamIds;
		const only =
			typeof workspaceId === "string" && typeof slug === "string"
				? {
						workspaceId,
						slug,
						teamIds: Array.isArray(teamIds) ? (teamIds as string[]) : null,
					}
				: null;
		// What an upload address is later checked against: the agent's key, or the one approval the
		// OAuth client's access rests on, with the expiry of the credential verified for this call.
		// A credential with no verified expiry gets one in the past, so its addresses never work.
		const asker = async (): Promise<UploadAsker> => {
			if (typeof keyId === "string") return { kind: "key", id: keyId };
			const consentId = authInfo.extra?.consentId;
			if (typeof consentId !== "string") {
				throw new Error("The access this call came with was taken back");
			}
			const expires = authInfo.expiresAt;
			return {
				kind: "grant",
				id: consentId,
				credentialExpires: typeof expires === "number" ? expires : 0,
			};
		};
		return createTrackServer(
			accessFor(
				userId,
				authInfo.clientId,
				origin,
				only,
				asker,
				typeof undoGroup === "string" ? undoGroup : undefined,
			),
			{ figures },
		);
	});

	const serveAgent = async (request: Request, key: string) => {
		const lookup = await findAgentByKey(db, key);
		if (lookup.status !== "live") {
			// No resource metadata: an agent key is not something OAuth can replace.
			const expired = lookup.status === "expired";
			const message = expired ? "Agent key expired" : "Invalid agent key";
			const description = expired
				? "The agent key expired"
				: "The agent key was revoked, or its agent deleted";
			return Response.json(
				{ jsonrpc: "2.0", error: { code: -32000, message }, id: null },
				{
					status: 401,
					headers: {
						"WWW-Authenticate": `Bearer error="invalid_token", error_description="${description}"`,
					},
				},
			);
		}
		const { agent } = lookup;
		return mcpHandler.fetch(request, {
			authInfo: {
				token: key,
				// One id per agent, whichever key it uses, like one per OAuth client.
				clientId: `agent:${agent.userId}`,
				scopes: [MCP_SCOPE],
				resource: new URL(resource),
				extra: {
					userId: agent.userId,
					workspaceId: agent.workspaceId,
					slug: agent.slug,
					keyId: agent.keyId,
					teamIds: agent.teamIds,
					undoGroup: await agentRunGroup(request, agent),
				},
			},
		});
	};

	const serveMachine = async (
		request: Request,
		token: string,
		{ clientId, expiresAt }: { clientId: string; expiresAt: number },
	) => {
		const rows = await machineWorkspaces(db, clientId);
		if (rows.length === 0) return invalidMachineToken();
		let mcpRequest = request;
		if (request.method === "POST") {
			const raw = await readText(request, MACHINE_REQUEST_BYTES);
			if (raw === null) {
				return Response.json(
					{
						jsonrpc: "2.0",
						error: { code: -32000, message: "Machine MCP request is too large" },
						id: null,
					},
					{ status: 413 },
				);
			}
			const write = writeToolCall(raw);
			if (write) {
				return Response.json(
					{
						jsonrpc: "2.0",
						error: {
							code: -32001,
							message: `The ${MACHINE_READ_SCOPE} scope does not allow ${write.name}; ask for a write scope`,
						},
						id: write.id,
					},
					{ status: 403 },
				);
			}
			mcpRequest = new Request(request, { body: raw });
		}
		return mcpHandler.fetch(mcpRequest, {
			authInfo: {
				token,
				clientId,
				scopes: [MACHINE_READ_SCOPE],
				expiresAt,
				resource: new URL(resource),
				extra: { machineClientId: clientId, machineRows: JSON.stringify(rows) },
			},
		});
	};

	const serve = (request: Request, claims: JWTPayload) => {
		const clientId = typeof claims.azp === "string" ? claims.azp : claims.client_id;
		return mcpHandler.fetch(request, {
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

	// Built on the first request, once Better Auth's context has resolved. The handler itself is
	// kept rather than a promise of it, so no request waits on work another request started.
	let handler: ((request: Request) => Promise<Response>) | undefined;
	return async (request: Request) => {
		const key = bearerToken(request);
		if (key && isAgentKey(key)) return serveAgent(request, key);
		if (key && idIssuer && saysMachineIssuer(key, idIssuer)) {
			try {
				const claims = await verifyMachineToken(key, idIssuer, resource);
				if (!claims) return invalidMachineToken();
				return serveMachine(request, key, claims);
			} catch (error) {
				if (error instanceof MissingReadScope) {
					return Response.json(
						{
							jsonrpc: "2.0",
							error: { code: -32001, message: error.message },
							id: null,
						},
						{ status: 403 },
					);
				}
				// Not a 401: that would tell the client its token is bad.
				if (error instanceof MachineKeysUnavailable) {
					console.error("mcp: machine token keys could not be reached", {
						cause: error.cause instanceof Error ? error.cause.name : typeof error.cause,
					});
					return Response.json(
						{ jsonrpc: "2.0", error: { code: -32000, message: error.message }, id: null },
						{ status: 503, headers: { "Retry-After": "60" } },
					);
				}
				throw error;
			}
		}
		if (!handler) {
			const { baseURL, internalAdapter } = await getAuth().$context;
			handler = protectResource(
				{
					issuer: baseURL,
					resource,
					requiredScopes: [MCP_SCOPE],
					// offline_access lets clients refresh tokens instead of asking the user again.
					challengeScopes: [MCP_SCOPE, "offline_access"],
					jwks: () => getAuth().api.getJwks(),
					dpopReplayStore: createDpopReplayStore(internalAdapter),
					// Agent keys never get here: they are served above and revoked in workspace settings.
					stillGranted: ({ sub, consent_id: consentId }) =>
						typeof sub === "string" && typeof consentId === "string"
							? hasConsent(db, sub, consentId, MCP_SCOPE)
							: Promise.resolve(false),
				},
				serve,
			);
		}
		return handler(request);
	};
}

function bearerToken(request: Request): string | null {
	return /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
}

/**
 * What a caller reaches: every workspace the user is in, or, for an agent's key, the one
 * workspace the key was made for.
 */
export function accessFor(
	userId: string,
	oauthClientId: string,
	origin: string,
	only: { workspaceId: string; slug: string; teamIds?: readonly string[] | null } | null,
	asker: () => Promise<UploadAsker>,
	undoGroup?: string,
): TrackAccess {
	// Field-level conflict detection treats a client's own writes as never conflicting, so each
	// OAuth client gets one stable id. Mutation ids stay unique per call.
	const clientId = `mcp:${oauthClientId}`.slice(0, 64);
	return {
		origin,
		async workspaces() {
			const all = await listWorkspaces(db, userId);
			return only ? all.filter((workspace) => workspace.slug === only.slug) : all;
		},
		async workspace(slug) {
			const membership = await findMembership(db, slug, userId);
			if (!membership || (only && membership.workspaceId !== only.workspaceId)) return null;
			const stub = workspaceStub(membership);
			// An empty list is a limit to nothing, never no limit.
			const teamIds = only?.teamIds ?? undefined;
			const access: WorkspaceAccess = {
				slug,
				me: membership.profile,
				directory: () => stub.directory(),
				issues: (query: IssueQuery) => stub.issues(query),
				issuePage: (query, version) => stub.issuePage(query, version),
				changes: (since, limit) => stub.changes(since, limit, teamIds),
				waiting: (limit, after) => stub.waiting(membership.profile.id, limit, after, teamIds),
				issue: (id) => stub.issue(id),
				issueByKey: (teamKey, number) => stub.issueByKey(teamKey, number),
				comments: (issueId) => stub.comments(issueId),
				insightSource: (scope) => stub.insightSource(scope),
				projectUpdates: (projectId) => stub.projectUpdates(projectId),
				proposals: (issueId) => stub.proposals(issueId),
				relations: (issueId) => stub.relations(issueId),
				pullRequests: (issueId) => stub.pullRequests(issueId),
				lastSortOrder: () => stub.lastSortOrder(),
				readAttachment: async (issueId, path, preview) =>
					downloadAddress(origin, {
						workspaceId: membership.workspaceId,
						userId,
						asker: await asker(),
						issueId,
						path,
						preview,
						visible: (canonical) => stub.canReadAttachment(issueId, canonical, teamIds),
					}),
				uploadAddress: async (file) =>
					uploadAddress(origin, {
						...file,
						workspaceId: membership.workspaceId,
						userId,
						asker: await asker(),
					}),
				openPanel: (input) => stub.openPanel(membership.profile, input),
				submitPosition: (input) => stub.submitPosition(membership.profile, input),
				getPanel: (input) => stub.getPanel(membership.profile, input),
				mutate: (mutation: MutationInput) =>
					asMember(db, membership, async () =>
						stub.mutate(membership.profile, clientId, uuidv7(), mutation, undoGroup, "mcp"),
					),
				fileReport: (mutation: MutationInput) =>
					asMember(db, membership, async () =>
						stub.fileRequestOnce(membership.profile, clientId, uuidv7(), mutation),
					),
			};
			return teamIds
				? limitToTeams(access, teamIds, {
						projectTeams: async () => stub.projectTeams(),
						commentTeam: async (id) => stub.commentTeam(id),
					})
				: access;
		},
	};
}

function invalidMachineToken(): Response {
	return Response.json(
		{ jsonrpc: "2.0", error: { code: -32000, message: "Invalid machine token" }, id: null },
		{
			status: 401,
			headers: {
				"WWW-Authenticate": `Bearer error="invalid_token", error_description="The machine token was refused"`,
			},
		},
	);
}

/** Finds a direct write call in a POST's JSON-RPC body, so it can answer 403 before dispatch. */
function writeToolCall(raw: string): { name: string; id: unknown } | null {
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return null;
	}
	const messages = Array.isArray(body) ? body : [body];
	for (const message of messages) {
		if (typeof message !== "object" || message === null) continue;
		const call = message as { method?: unknown; params?: unknown; id?: unknown };
		if (call.method !== "tools/call" || typeof call.params !== "object" || call.params === null) {
			continue;
		}
		const name = (call.params as { name?: unknown }).name;
		if (typeof name === "string" && WRITE_TOOL_NAMES.has(name))
			return { name, id: call.id ?? null };
	}
	return null;
}

/** What an ID machine client reaches: exactly the workspaces whose admins added its id. */
function machineAccessFor(clientId: string, rows: MachineWorkspace[], origin: string): TrackAccess {
	const profile = {
		id: `machine:${clientId}`.slice(0, 64),
		name: `Machine client ${clientId}`,
		email: "machine-client@machine.invalid",
		image: null,
		role: "agent" as const,
	};
	const forbidden = () => {
		throw new Error(`The ${MACHINE_READ_SCOPE} scope does not allow writes`);
	};
	return {
		origin,
		readOnly: { scope: MACHINE_READ_SCOPE },
		workspaces: async () => rows.map(({ slug, name }) => ({ slug, name, role: "agent" as const })),
		async workspace(slug) {
			const row = rows.find((workspace) => workspace.slug === slug);
			if (!row) return null;
			const stub = workspaceStub({ workspaceId: row.workspaceId, jurisdiction: row.jurisdiction });
			const access: WorkspaceAccess = {
				slug,
				me: profile,
				// A machine reader is not a member, and reads no one's address.
				directory: async () => redactDirectory(await stub.directory()),
				// Only members can receive requests. The synthetic machine ID is for display only.
				waiting: async (_limit, after) =>
					after === undefined ? { items: [], nextCursor: null } : null,
				issues: (query: IssueQuery) => stub.issues(query),
				issuePage: (query, version) => stub.issuePage(query, version),
				changes: (since, limit) => stub.changes(since, limit),
				issue: (id) => stub.issue(id),
				issueByKey: (teamKey, number) => stub.issueByKey(teamKey, number),
				comments: (issueId) => stub.comments(issueId),
				insightSource: (scope) => stub.insightSource(scope),
				projectUpdates: (projectId) => stub.projectUpdates(projectId),
				proposals: (issueId) => stub.proposals(issueId),
				relations: (issueId) => stub.relations(issueId),
				pullRequests: (issueId) => stub.pullRequests(issueId),
				lastSortOrder: () => stub.lastSortOrder(),
				uploadAddress: async () => forbidden(),
				openPanel: async () => forbidden(),
				submitPosition: async () => forbidden(),
				getPanel: async () => forbidden(),
				mutate: async () => forbidden(),
			};
			return access;
		},
	};
}
