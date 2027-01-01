import { type GatewayAuditEvent, isAdminRole } from "@gateweave/track-protocol";
import type { BetterAuthPlugin } from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
	sessionMiddleware,
} from "better-auth/api";
import { and, asc, count, eq, exists, like, notExists, or, type SQL } from "drizzle-orm";
import * as v from "valibot";
import { rejectArrays, serverInput } from "../../lib/server-input";
import type { Database } from "../db";
import { schema } from "../db";
import { toRole } from "../roles";

/**
 * Agent members: users an admin creates for an AI agent, with the `agent` role in one workspace.
 * They have no password and no session, so they never sign in. They reach the workspace with a
 * key, over MCP, and act through the same mutations as everyone else (see `docs/ecosystem.md`).
 */

export const AGENT_ROLE = "agent";

/**
 * Agents' addresses. `.invalid` can never resolve (RFC 2606), so no mail reaches anyone, and
 * nobody can sign up, sign in or be invited under one.
 */
export const AGENT_EMAIL_DOMAIN = "agents.invalid";

export const MAX_AGENTS_PER_WORKSPACE = 50;
export const MAX_KEYS_PER_AGENT = 5;

const KEY_PREFIX = "gwt_";
const KEY_PATTERN = /^gwt_[A-Za-z0-9_-]{43}$/;
/** How much of a key is kept to tell keys apart: the prefix and 8 characters, of 47. */
const KEY_START_LENGTH = 12;
/** A key's last use is written at most this often, not on every call. */
const LAST_USED_PRECISION_MS = 5 * 60 * 1000;

export function isAgentEmail(email: string): boolean {
	return email.trim().toLowerCase().endsWith(`@${AGENT_EMAIL_DOMAIN}`);
}

/** Whether a bearer token has the shape of an agent key. Says nothing about whether it works. */
export function isAgentKey(token: string): boolean {
	return KEY_PATTERN.test(token);
}

/** A new key: 256 random bits. Only its hash and its first characters are stored. */
async function newKey() {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	const secret = `${KEY_PREFIX}${btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "")}`;
	return { secret, start: secret.slice(0, KEY_START_LENGTH), hash: await hashKey(secret) };
}

async function hashKey(key: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface AgentByKey {
	keyId: string;
	userId: string;
	workspaceId: string;
	slug: string;
	/** The teams the key is limited to, or null for all of them. */
	teamIds: string[] | null;
}

/** What an agent key resolves to: the live member, an expired key, or no usable key. */
export type AgentKeyLookup =
	| { status: "live"; agent: AgentByKey }
	| { status: "expired" }
	| { status: "invalid" };

/**
 * The agent a key belongs to, while it is still an agent member of the workspace the key was made
 * for. Notes a live key's use, at most every few minutes.
 */
export async function findAgentByKey(db: Database, key: string): Promise<AgentKeyLookup> {
	if (!isAgentKey(key)) return { status: "invalid" };
	const { agentKey, member, organization } = schema;
	const row = await db
		.select({
			keyId: agentKey.id,
			userId: agentKey.userId,
			workspaceId: agentKey.organizationId,
			slug: organization.slug,
			lastUsedAt: agentKey.lastUsedAt,
			expiresAt: agentKey.expiresAt,
			teamIds: agentKey.teamIds,
		})
		.from(agentKey)
		.innerJoin(
			member,
			and(
				eq(member.userId, agentKey.userId),
				eq(member.organizationId, agentKey.organizationId),
				eq(member.role, AGENT_ROLE),
			),
		)
		.innerJoin(organization, eq(organization.id, agentKey.organizationId))
		.where(eq(agentKey.hash, await hashKey(key)))
		.get();
	if (!row) return { status: "invalid" };
	const now = Date.now();
	if (agentKeyExpired(row.expiresAt, now)) return { status: "expired" };
	if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > LAST_USED_PRECISION_MS) {
		await db
			.update(agentKey)
			.set({ lastUsedAt: new Date(now) })
			.where(eq(agentKey.id, row.keyId))
			.run();
	}
	return {
		status: "live",
		agent: {
			keyId: row.keyId,
			userId: row.userId,
			workspaceId: row.workspaceId,
			slug: row.slug,
			teamIds: keyTeams(row.teamIds),
		},
	};
}

/**
 * The teams a stored key is limited to, or null for all. Anything stored that is not a list of
 * ids limits the key to nothing, so a bad row never opens more.
 */
export function keyTeams(stored: string | null): string[] | null {
	if (stored === null) return null;
	try {
		const list: unknown = JSON.parse(stored);
		return Array.isArray(list) ? list.filter((item) => typeof item === "string") : [];
	} catch {
		return [];
	}
}

/** Whether this key of the agent still exists. Revoking a key, or deleting its agent, ends it. */
export async function hasAgentKey(
	db: Database,
	keyId: string,
	userId: string,
	workspaceId: string,
): Promise<boolean> {
	const { agentKey } = schema;
	const row = await db
		.select({ id: agentKey.id, expiresAt: agentKey.expiresAt })
		.from(agentKey)
		.where(
			and(
				eq(agentKey.id, keyId),
				eq(agentKey.userId, userId),
				eq(agentKey.organizationId, workspaceId),
			),
		)
		.get();
	return row !== undefined && !agentKeyExpired(row.expiresAt);
}

/**
 * Deletes agents that no longer belong to a workspace. An agent belongs to one workspace only, so
 * once that workspace is gone, nothing else can use it. Anyone with a way to sign in is a person,
 * whatever their address, and is never touched.
 */
export async function deleteOrphanedAgents(db: Database): Promise<void> {
	const { account, member, user } = schema;
	await db
		.delete(user)
		.where(
			and(
				like(user.email, `%@${AGENT_EMAIL_DOMAIN}`),
				notExists(db.select({ id: member.id }).from(member).where(eq(member.userId, user.id))),
				notExists(db.select({ id: account.id }).from(account).where(eq(account.userId, user.id))),
			),
		)
		.run();
}

/** Deletes an agent's account with its membership and keys. */
function deleteAgentRows(db: Database, agentId: string) {
	return db.batch([
		db.delete(schema.agentKey).where(eq(schema.agentKey.userId, agentId)),
		db.delete(schema.member).where(eq(schema.member.userId, agentId)),
		db.delete(schema.user).where(eq(schema.user.id, agentId)),
	]);
}

/** Deletes the named workspace's agent for a signed undo or a cleanup holding its claim. */
export async function removeAgentOf(
	db: Database,
	workspaceId: string,
	agentId: string,
	condition?: SQL,
): Promise<string | null> {
	const { member, user } = schema;
	const membership = db
		.select({ id: member.id })
		.from(member)
		.where(
			and(
				eq(member.organizationId, workspaceId),
				eq(member.userId, agentId),
				eq(member.role, AGENT_ROLE),
			),
		);
	// Membership and keys cascade from the user in this same statement.
	const removed = await db
		.delete(user)
		.where(and(eq(user.id, agentId), exists(membership), condition))
		.returning({ name: user.name })
		.get();
	return removed?.name ?? null;
}

export interface AgentKeyInfo {
	id: string;
	/** The key's first characters, as shown in settings. */
	start: string;
	createdAt: number;
	lastUsedAt: number | null;
	expiresAt: number | null;
	/** The teams the key is limited to, or null for all of them. */
	teamIds: string[] | null;
}

export interface AgentInfo {
	id: string;
	name: string;
	image: string | null;
	createdAt: number;
	keys: AgentKeyInfo[];
}

export const agentName = v.pipe(v.string(), v.trim(), v.minCodePoints(1), v.maxCodePoints(80));
const id = v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64));
/** The most teams one key can name. */
export const MAX_AGENT_KEY_TEAMS = 50;
/** A key's teams when it is made. Leaving it out means all; an empty list is refused. */
const agentKeyTeams = v.pipe(
	v.array(id),
	v.minLength(1, "Choose at least one team"),
	v.maxLength(MAX_AGENT_KEY_TEAMS),
);
/** The largest millisecond value a JavaScript Date represents. */
export const MAX_AGENT_KEY_EXPIRY = 8_640_000_000_000_000;

/** A key expiry the database can faithfully represent later: finite, integral, future, in range. */
export const agentKeyExpiry = v.pipe(
	v.number(),
	v.safeInteger(),
	v.minValue(1),
	v.check(
		(value) => Number.isFinite(value) && value <= MAX_AGENT_KEY_EXPIRY,
		"The expiry must be a representable date",
	),
	v.check((value) => value > Date.now(), "The expiry must be in the future"),
);

/** Whether a stored expiry refuses the key now. An invalid non-null one fails closed. */
export function agentKeyExpired(expiresAt: Date | null, now = Date.now()): boolean {
	if (expiresAt === null) return false;
	const time = expiresAt.getTime();
	return !Number.isFinite(time) || time <= now;
}

export interface AgentMembersOptions {
	db: Database;
	/** Called after an agent joins, changes or leaves a workspace, as for people. */
	onMembershipChange?: (workspaceId: string, userId: string) => Promise<void>;
	/** Called after an admin's change to an agent or its keys, for the workspace's audit log. */
	onAudit?: ((workspaceId: string, event: GatewayAuditEvent) => Promise<void>) | undefined;
}

export function agentMembers({ db, onMembershipChange, onAudit }: AgentMembersOptions) {
	const { agentKey, member, user } = schema;

	async function requireAdmin(organizationId: string, userId: string) {
		const row = await db
			.select({ role: member.role })
			.from(member)
			.where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
			.get();
		if (!row || !isAdminRole(toRole(row.role))) {
			throw new APIError("FORBIDDEN", { message: "Only workspace admins can manage agents" });
		}
	}

	/** An agent and its workspace, for an admin of that workspace. */
	async function agentForAdmin(agentId: string, userId: string) {
		const agent = await db
			.select({ id: user.id, name: user.name, organizationId: member.organizationId })
			.from(member)
			.innerJoin(user, eq(member.userId, user.id))
			.where(and(eq(member.userId, agentId), eq(member.role, AGENT_ROLE)))
			.get();
		if (!agent) throw new APIError("NOT_FOUND", { message: "That agent was deleted" });
		await requireAdmin(agent.organizationId, userId);
		return agent;
	}

	async function insertKey(
		agentId: string,
		organizationId: string,
		expiresAt?: number,
		chosen?: string[],
	) {
		const teamIds = chosen ? [...new Set(chosen)] : null;
		const key = await newKey();
		const createdAt = new Date();
		const keyId = crypto.randomUUID();
		await db
			.insert(agentKey)
			.values({
				id: keyId,
				userId: agentId,
				organizationId,
				...key,
				createdAt,
				expiresAt: expiresAt === undefined ? null : new Date(expiresAt),
				teamIds: teamIds && JSON.stringify(teamIds),
			})
			.run();
		const info: AgentKeyInfo = {
			id: keyId,
			start: key.start,
			createdAt: createdAt.getTime(),
			lastUsedAt: null,
			expiresAt: expiresAt ?? null,
			teamIds,
		};
		return { info, secret: key.secret };
	}

	async function changed(organizationId: string, agentId: string) {
		await onMembershipChange?.(organizationId, agentId);
	}

	/** Tells the workspace's audit log, after the change, in the background where it can. */
	async function audit(
		ctx: { context: { runInBackgroundOrAwait: (work: Promise<unknown>) => unknown } },
		organizationId: string,
		event: GatewayAuditEvent,
	) {
		if (onAudit) await ctx.context.runInBackgroundOrAwait(onAudit(organizationId, event));
	}

	return {
		id: "agent-members",
		schema: {
			agentKey: {
				fields: {
					userId: {
						type: "string",
						required: true,
						references: { model: "user", field: "id", onDelete: "cascade" },
						index: true,
					},
					organizationId: {
						type: "string",
						required: true,
						references: { model: "organization", field: "id", onDelete: "cascade" },
						index: true,
					},
					start: { type: "string", required: true },
					hash: { type: "string", required: true, unique: true },
					createdAt: { type: "date", required: true },
					lastUsedAt: { type: "date", required: false },
					expiresAt: { type: "date", required: false },
					// A JSON list of team ids, set when the key is made and never changed.
					teamIds: { type: "string", required: false },
				},
			},
		},
		endpoints: {
			listAgents: createAuthEndpoint(
				"/agents/list",
				{
					method: "GET",
					query: serverInput(rejectArrays(v.object({ organizationId: id }))),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const { organizationId } = ctx.query;
					await requireAdmin(organizationId, ctx.context.session.user.id);
					const rows = await db
						.select({
							id: user.id,
							name: user.name,
							image: user.image,
							createdAt: member.createdAt,
							key: {
								id: agentKey.id,
								start: agentKey.start,
								createdAt: agentKey.createdAt,
								lastUsedAt: agentKey.lastUsedAt,
								expiresAt: agentKey.expiresAt,
								teamIds: agentKey.teamIds,
							},
						})
						.from(member)
						.innerJoin(user, eq(member.userId, user.id))
						.leftJoin(agentKey, eq(agentKey.userId, user.id))
						.where(and(eq(member.organizationId, organizationId), eq(member.role, AGENT_ROLE)))
						.orderBy(asc(user.name), asc(agentKey.createdAt))
						.all();
					const agents = new Map<string, AgentInfo>();
					for (const row of rows) {
						const agent = agents.get(row.id) ?? {
							id: row.id,
							name: row.name,
							image: row.image,
							createdAt: row.createdAt.getTime(),
							keys: [],
						};
						agents.set(row.id, agent);
						if (row.key) {
							agent.keys.push({
								id: row.key.id,
								start: row.key.start,
								createdAt: row.key.createdAt.getTime(),
								lastUsedAt: row.key.lastUsedAt?.getTime() ?? null,
								expiresAt: row.key.expiresAt?.getTime() ?? null,
								teamIds: keyTeams(row.key.teamIds),
							});
						}
					}
					return ctx.json([...agents.values()]);
				},
			),

			createAgent: createAuthEndpoint(
				"/agents/create",
				{
					method: "POST",
					body: serverInput(
						rejectArrays(
							v.object({
								organizationId: id,
								name: agentName,
								expiresAt: v.optional(agentKeyExpiry),
								teamIds: v.optional(agentKeyTeams),
							}),
						),
					),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const { organizationId, name } = ctx.body;
					await requireAdmin(organizationId, ctx.context.session.user.id);
					const existing = await db
						.select({ n: count() })
						.from(member)
						.where(and(eq(member.organizationId, organizationId), eq(member.role, AGENT_ROLE)))
						.get();
					if ((existing?.n ?? 0) >= MAX_AGENTS_PER_WORKSPACE) {
						throw new APIError("BAD_REQUEST", {
							message: `A workspace can have ${MAX_AGENTS_PER_WORKSPACE} agents`,
						});
					}

					const agentId = crypto.randomUUID();
					const now = new Date();
					await db.batch([
						db.insert(user).values({
							id: agentId,
							name,
							email: `${agentId}@${AGENT_EMAIL_DOMAIN}`,
							emailVerified: false,
							image: null,
							createdAt: now,
							updatedAt: now,
						}),
						db.insert(member).values({
							id: crypto.randomUUID(),
							organizationId,
							userId: agentId,
							role: AGENT_ROLE,
							createdAt: now,
						}),
					]);
					let key: Awaited<ReturnType<typeof insertKey>>;
					try {
						const { expiresAt, teamIds } = ctx.body;
						key = await insertKey(agentId, organizationId, expiresAt, teamIds);
						await changed(organizationId, agentId);
					} catch (error) {
						// The member is there but nobody was shown a key for it: take back exactly the rows
						// this call wrote, whose id is known here, and let the original error through.
						try {
							await deleteAgentRows(db, agentId);
							await changed(organizationId, agentId);
						} catch {
							// Never over the original error, and nothing secret is in this line.
							console.error("agents: could not remove an agent whose creation failed");
						}
						throw error;
					}
					await audit(ctx, organizationId, {
						actorId: ctx.context.session.user.id,
						action: "agent.created",
						target: { type: "agent", id: agentId, label: name },
					});
					const agent: AgentInfo = {
						id: agentId,
						name,
						image: null,
						createdAt: now.getTime(),
						keys: [key.info],
					};
					return ctx.json({ agent, key: key.secret });
				},
			),

			updateAgent: createAuthEndpoint(
				"/agents/update",
				{
					method: "POST",
					body: serverInput(rejectArrays(v.object({ agentId: id, name: agentName }))),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					await db
						.update(user)
						.set({ name: ctx.body.name, updatedAt: new Date() })
						.where(eq(user.id, agent.id))
						.run();
					await changed(agent.organizationId, agent.id);
					if (agent.name !== ctx.body.name) {
						await audit(ctx, agent.organizationId, {
							actorId: ctx.context.session.user.id,
							action: "agent.renamed",
							target: { type: "agent", id: agent.id, label: ctx.body.name },
							detail: { from: agent.name, to: ctx.body.name },
						});
					}
					return ctx.json({ id: agent.id, name: ctx.body.name });
				},
			),

			createAgentKey: createAuthEndpoint(
				"/agents/create-key",
				{
					method: "POST",
					body: serverInput(
						rejectArrays(
							v.object({
								agentId: id,
								expiresAt: v.optional(agentKeyExpiry),
								teamIds: v.optional(agentKeyTeams),
							}),
						),
					),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					const keys = await db
						.select({ n: count() })
						.from(agentKey)
						.where(eq(agentKey.userId, agent.id))
						.get();
					if ((keys?.n ?? 0) >= MAX_KEYS_PER_AGENT) {
						throw new APIError("BAD_REQUEST", {
							message: `An agent can have ${MAX_KEYS_PER_AGENT} keys. Revoke one first.`,
						});
					}
					const { expiresAt, teamIds } = ctx.body;
					const key = await insertKey(agent.id, agent.organizationId, expiresAt, teamIds);
					await audit(ctx, agent.organizationId, {
						actorId: ctx.context.session.user.id,
						action: "agent.keyCreated",
						target: { type: "agent", id: agent.id, label: agent.name },
					});
					return ctx.json({ key: key.info, secret: key.secret });
				},
			),

			revokeAgentKey: createAuthEndpoint(
				"/agents/revoke-key",
				{
					method: "POST",
					body: serverInput(rejectArrays(v.object({ keyId: id }))),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const key = await db
						.select({
							id: agentKey.id,
							organizationId: agentKey.organizationId,
							agentId: agentKey.userId,
						})
						.from(agentKey)
						.where(eq(agentKey.id, ctx.body.keyId))
						.get();
					if (!key) throw new APIError("NOT_FOUND", { message: "That key was revoked" });
					await requireAdmin(key.organizationId, ctx.context.session.user.id);
					await db.delete(agentKey).where(eq(agentKey.id, key.id)).run();
					await audit(ctx, key.organizationId, {
						actorId: ctx.context.session.user.id,
						action: "agent.keyRevoked",
						target: { type: "agent", id: key.agentId, label: null },
					});
					return ctx.json({ id: key.id });
				},
			),

			deleteAgent: createAuthEndpoint(
				"/agents/delete",
				{
					method: "POST",
					body: serverInput(rejectArrays(v.object({ agentId: id }))),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const agent = await agentForAdmin(ctx.body.agentId, ctx.context.session.user.id);
					// The workspace keeps the agent's name for what it did, as it does for people who
					// leave; the account itself goes, with its membership and keys.
					await deleteAgentRows(db, agent.id);
					await changed(agent.organizationId, agent.id);
					await audit(ctx, agent.organizationId, {
						actorId: ctx.context.session.user.id,
						action: "agent.deleted",
						target: { type: "agent", id: agent.id, label: agent.name },
					});
					return ctx.json({ id: agent.id });
				},
			),
		},

		hooks: {
			before: [
				{
					// Nobody signs up, signs in, recovers, verifies or is invited under an agent's
					// address, and no one takes one as their own.
					matcher: (ctx) => EMAIL_FIELDS.has(ctx.path ?? ""),
					handler: createAuthMiddleware(async (ctx) => {
						const field = EMAIL_FIELDS.get(ctx.path) ?? "email";
						const email: unknown = ctx.body?.[field];
						if (typeof email === "string" && isAgentEmail(email)) {
							throw new APIError("BAD_REQUEST", {
								message: "That address belongs to an agent",
							});
						}
					}),
				},
				{
					// Agents are managed in their own settings, where deleting one also revokes its keys.
					// An agent's role never changes: as an admin, a key would manage the workspace.
					matcher: (ctx) =>
						ctx.path === "/organization/update-member-role" ||
						ctx.path === "/organization/remove-member",
					handler: createAuthMiddleware(async (ctx) => {
						const memberId: unknown = ctx.body?.memberId ?? ctx.body?.memberIdOrEmail;
						if (typeof memberId !== "string") return;
						const target = await db
							.select({ role: member.role })
							.from(member)
							.innerJoin(user, eq(member.userId, user.id))
							.where(or(eq(member.id, memberId), eq(user.email, memberId.trim().toLowerCase())))
							.all();
						if (target.some((row) => toRole(row.role) === AGENT_ROLE)) {
							throw new APIError("FORBIDDEN", {
								message: "Manage agents in the workspace's agent settings",
							});
						}
					}),
				},
			],
			after: [
				{
					// A deleted workspace takes its agents' memberships and keys with it. The agents
					// themselves belonged nowhere else, so they go too.
					matcher: (ctx) => ctx.path === "/organization/delete",
					handler: createAuthMiddleware(() => deleteOrphanedAgents(db)),
				},
			],
		},

		rateLimit: [
			// Each agent is a Durable Object member and each key a credential; nobody needs many.
			{ pathMatcher: (path) => path === "/agents/create", window: 60, max: 10 },
			{ pathMatcher: (path) => path === "/agents/create-key", window: 60, max: 20 },
		],
	} satisfies BetterAuthPlugin;
}

/** Paths that take an address, and the body field it is in. */
const EMAIL_FIELDS: ReadonlyMap<string, string> = new Map([
	["/sign-up/email", "email"],
	["/sign-in/email", "email"],
	["/request-password-reset", "email"],
	["/send-verification-email", "email"],
	["/change-email", "newEmail"],
	["/organization/invite-member", "email"],
]);
