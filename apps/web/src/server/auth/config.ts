import { mcp } from "@better-auth/mcp";
import type { GatewayAuditEvent } from "@gateweave/track-protocol";
import type { BetterAuthRateLimitOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { jwt, organization } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { and, eq } from "drizzle-orm";
import * as v from "valibot";
import { rejectArrays } from "#/lib/server-input";
import { invitationLink } from "../../lib/invitation-link";
import { slugProblem } from "../../lib/slug";
import type { Database } from "../db";
import { schema } from "../db";
import { VISITOR_DOMAIN } from "../demo/visitor-domain";
import type { Mailer } from "../email/mailer";
import { invitationEmail, passwordResetEmail, verificationEmail } from "../email/templates";
import { toRole } from "../roles";
import { refuseWebAddress, tellOfChangedPassword, validName, validRename } from "./account-changes";
import { agentMembers } from "./agents";
import { auditEventOf, isAuditedPath, type Replaced } from "./audit";
import { CONFIRM_ADDRESS, confirmAddress, confirmationLink, READ_LINK } from "./confirm-address";
import { DELETE_ACCOUNT, deleteAccount } from "./delete-account";
import {
	deploymentPlugin,
	dropPass,
	grantPass,
	isProviderSignIn,
	mayMakeAccount,
	SIGN_UP_CLOSED,
} from "./deployment";
import { databaseAdapter } from "./duplicates";
import { EndedSessions } from "./ended-sessions";
import { externalWorkspaceConsent } from "./external-consent";
import { findConsentId } from "./grants";
import { endInvitationsWithoutInviter, refuseWithoutInviter } from "./invitations";
import { machineClients } from "./machine-clients";
import { type ClientMetadataConfig, trackClientDiscovery } from "./mcp-client-metadata";
import { type OidcProvider, oidcDatabaseHooks, oidcSignIn } from "./oidc-sign-in";
import { passwordTries, tellOfSpentTries } from "./password-tries";
import { passwordResetLink } from "./reset-link";
import { endOtherWaysIn } from "./reset-unconfirmed";
import { EXTERNAL_MCP_SCOPE, MCP_SCOPE } from "./scopes";
import { sessionOf } from "./session-of";

export interface AuthConfig {
	db: Database;
	secret: string;
	baseURL?: string | undefined;
	/**
	 * Marks cookies `Secure` whatever the base URL says. Without a pinned `baseURL`, Better Auth
	 * decides from NODE_ENV, which a Worker never has, and leaves the attribute off.
	 */
	secureCookies?: boolean | undefined;
	github?: { clientId: string; clientSecret: string } | undefined;
	/** An OpenID Connect provider to offer on the sign-in page. */
	oidc?: OidcProvider | undefined;
	/**
	 * URL of the MCP endpoint. Turns Track into an OAuth server that AI agents sign in to, with
	 * tokens bound to this URL. It must be canonical, so it needs a pinned `baseURL`.
	 */
	mcpResource?: string | undefined;
	/** URL of the read-only external MCP façade, when this deployment enables it. */
	externalMcpResource?: string | undefined;
	mcpClientMetadata?: ClientMetadataConfig | undefined;
	/** Called after any change to who belongs to a workspace, or with which role. */
	onMembershipChange?: (workspaceId: string, userId: string) => Promise<void>;
	/**
	 * Called after a workspace is made, before its membership reaches its Durable Object: where
	 * the object goes is noted here.
	 */
	onWorkspaceCreated?: (workspaceId: string) => Promise<void>;
	/** Called after a workspace is deleted. */
	onWorkspaceDeleted?: (workspaceId: string) => Promise<void>;
	/** Called after a workspace's slug changes, since webhook payloads link with it. */
	onWorkspaceRenamed?: (workspaceId: string, slug: string) => Promise<void>;
	/**
	 * Called after a change to a workspace's people, invitations or agents, or to the workspace
	 * itself, with who made it, for the workspace's audit log. In the background where it can be.
	 */
	onAudit?: (workspaceId: string, event: GatewayAuditEvent) => Promise<void>;
	/** Called in the background after someone deletes their account. */
	onAccountDeleted?: (userId: string) => Promise<void>;
	/** The deployment's privacy page, named where the only owner of a workspace is refused. */
	privacyPolicy?: string;
	/** Called after a user's profile changes. */
	onUserUpdated?: (userId: string) => Promise<void>;
	/**
	 * Called in the background after sessions end before their time: signed out, revoked, or
	 * ended by a password reset or by deleting the user. Once per user per request, with every
	 * session of theirs that ended in it. Sync sockets opened with them must close.
	 */
	onSessionsEnded?: (userId: string, sessionIds: string[]) => Promise<void>;
	/**
	 * The public demo: accounts are created only by the server, so these paths refuse requests
	 * that arrive over HTTP (see DEMO_BLOCKED_PATHS). Server-side `auth.api` calls are unaffected.
	 */
	demo?: boolean | undefined;
	/** Sends email. Without it, password reset is off and invitations are links to share. */
	mailer?: Mailer | undefined;
	/** Keeps work such as sending email going after the response, like `ctx.waitUntil`. */
	runInBackground?: ((work: Promise<unknown>) => void) | undefined;
	/** Where rate limits are counted. This isolate's memory without it. */
	rateLimitStorage?: BetterAuthRateLimitOptions["customStorage"];
	/** Whether someone signed in as this person may offer another password. Unlimited without it. */
	allowPasswordTry?: ((userId: string) => Promise<boolean>) | undefined;
	/** Whether this person may be emailed about those tries running out. Never without it. */
	allowSpentTriesEmail?: ((userId: string) => Promise<boolean>) | undefined;
	/**
	 * Whether this person may send one more invitation by email, counting it if so: at most
	 * `INVITATION_EMAILS_PER_DAY`. No limit of this kind without it.
	 */
	allowInvitationEmail?: ((userId: string) => Promise<boolean>) | undefined;
}

export { EXTERNAL_MCP_SCOPE, MCP_SCOPE } from "./scopes";

const OPERATOR_GRANT_SCOPES = ["openid", "profile", "email", "offline_access", MCP_SCOPE];

const EXTERNAL_GRANT_SCOPES = new Set([
	"openid",
	"profile",
	"email",
	"offline_access",
	EXTERNAL_MCP_SCOPE,
]);

/** External read access is never one scope among operator scopes: the consent must mean exactly one thing. */
function refuseMixedExternalScopes(scopes: readonly string[]) {
	if (!scopes.includes(EXTERNAL_MCP_SCOPE)) return;
	if (scopes.some((scope) => !EXTERNAL_GRANT_SCOPES.has(scope))) {
		throw new APIError("BAD_REQUEST", {
			message: "External read access cannot be combined with operator access",
		});
	}
}

function scopeList(scope: unknown): string[] {
	return typeof scope === "string" ? scope.split(" ").filter(Boolean) : [];
}

function optionalResourceList(resource: unknown): string[] | undefined {
	if (typeof resource === "string") return resource ? [resource] : undefined;
	if (!Array.isArray(resource)) return undefined;
	const resources = resource.filter(
		(each): each is string => typeof each === "string" && each.length > 0,
	);
	return resources.length > 0 ? resources : undefined;
}

function resourceList(resource: unknown): string[] {
	return optionalResourceList(resource) ?? [];
}

function hasOnlyExternalResource(resources: readonly string[], externalResource: string): boolean {
	return resources.length === 1 && resources[0] === externalResource;
}

/**
 * The external scope is meaningful only at the external audience. Without this, a no-resource
 * grant looks operator-shaped on consent and still carries user identity through OpenID.
 */
export function refuseExternalScopeOutsideResource(
	scopes: readonly string[],
	resources: readonly string[],
	externalResource: string | undefined,
) {
	if (!externalResource || !scopes.includes(EXTERNAL_MCP_SCOPE)) return;
	if (hasOnlyExternalResource(resources, externalResource)) return;
	throw new APIError("BAD_REQUEST", {
		error: "invalid_target",
		error_description: "External read access requires the external MCP resource",
		message: "External read access requires the external MCP resource",
	});
}

async function oauthTokenHash(token: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
	let binary = "";
	for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

const authorizationCodeValue = rejectArrays(
	v.object({
		query: rejectArrays(
			v.looseObject({
				scope: v.optional(v.string()),
				resource: v.optional(v.union([v.string(), v.pipe(v.array(v.string()), v.minLength(1))])),
			}),
		),
		resource: v.optional(v.array(v.string())),
	}),
);

/** Form parsing keeps only the last repeated key, so read the clone the endpoint keeps. */
async function requestResourceValues(
	request: Request | undefined,
	body: Record<string, unknown>,
): Promise<string[] | undefined> {
	const type = request?.headers.get("content-type")?.toLowerCase() ?? "";
	if (request && type.includes("application/x-www-form-urlencoded")) {
		try {
			const values = new URLSearchParams(await request.clone().text())
				.getAll("resource")
				.filter((value) => value.length > 0);
			if (values.length > 0) return values;
		} catch {
			// A direct API call has no cloned body; its parsed object is all there is.
		}
	}
	return optionalResourceList(body.resource);
}

function refuseSeveralResources(resources: readonly string[]) {
	if (resources.length <= 1) return;
	throw new APIError("BAD_REQUEST", {
		error: "invalid_target",
		error_description: "OAuth requests accept exactly one resource",
		message: "OAuth requests accept exactly one resource",
	});
}

/**
 * Repeats the audience rule before Better Auth consumes or rotates a grant. The access-token
 * claims extension is a second fence, but it never runs for a legacy grant with no audience.
 */
async function refuseInvalidExternalGrant(
	db: Database,
	body: Record<string, unknown> | undefined,
	externalResource: string | undefined,
	request: Request | undefined,
) {
	if (!externalResource || !body) return;
	const requestResources = (await requestResourceValues(request, body)) ?? [];
	refuseSeveralResources(requestResources);
	if (body.grant_type === "refresh_token" && typeof body.refresh_token === "string") {
		const stored = await db
			.select({
				userId: schema.oauthRefreshToken.userId,
				referenceId: schema.oauthRefreshToken.referenceId,
				scopes: schema.oauthRefreshToken.scopes,
				resources: schema.oauthRefreshToken.resources,
			})
			.from(schema.oauthRefreshToken)
			.where(eq(schema.oauthRefreshToken.token, await oauthTokenHash(body.refresh_token)))
			.get();
		if (!stored) {
			console.info("external OAuth token hook found no refresh grant");
			return;
		}
		const storedScopes = storedScopeList(stored.scopes) ?? [];
		refuseExternalScopeOutsideResource(
			body.scope === undefined ? storedScopes : scopeList(body.scope),
			storedResourceList(stored.resources) ?? [],
			externalResource,
		);
		if (
			storedScopes.includes(EXTERNAL_MCP_SCOPE) &&
			typeof stored.referenceId === "string" &&
			stored.referenceId
		) {
			const membership = await db
				.select({ id: schema.member.id })
				.from(schema.member)
				.where(
					and(
						eq(schema.member.organizationId, stored.referenceId),
						eq(schema.member.userId, stored.userId),
					),
				)
				.get();
			if (!membership) {
				throw new APIError("BAD_REQUEST", {
					error: "invalid_grant",
					error_description: "external workspace access is no longer granted",
				});
			}
		}
		return;
	}
	if (body.grant_type !== "authorization_code" || typeof body.code !== "string") return;
	const verification = await db
		.select({ value: schema.verification.value })
		.from(schema.verification)
		.where(eq(schema.verification.identifier, await oauthTokenHash(body.code)))
		.get();
	if (!verification) {
		console.info("external OAuth token hook found no authorization code");
		return;
	}
	try {
		const parsed = v.safeParse(authorizationCodeValue, JSON.parse(verification.value));
		if (!parsed.success) return;
		const storedResources =
			optionalResourceList(parsed.output.resource) ??
			optionalResourceList(parsed.output.query.resource);
		refuseExternalScopeOutsideResource(
			scopeList(parsed.output.query.scope),
			storedResources ?? [],
			externalResource,
		);
	} catch (error) {
		if (error instanceof APIError) throw error;
	}
}

export async function mcpAccessTokenClaims({
	db,
	externalMcpResource,
	user,
	client,
	scopes,
	resources,
	referenceId,
}: {
	db: Database;
	externalMcpResource: string | undefined;
	user: { id: string } | null | undefined;
	client: { clientId: string };
	scopes: string[];
	resources: string[] | undefined;
	referenceId: string | undefined;
}): Promise<Record<string, string>> {
	refuseExternalScopeOutsideResource(scopes, resources ?? [], externalMcpResource);
	if (!user) return {};
	// A token for the external façade must rest on its narrower approval. When
	// it is multi-audience, this can make `/mcp` refuse it too: that fails closed.
	const external =
		externalMcpResource !== undefined && resources?.includes(externalMcpResource) === true;
	const scope = external ? EXTERNAL_MCP_SCOPE : MCP_SCOPE;
	if (!scopes.includes(scope)) return {};
	if (external && !referenceId) {
		throw new APIError("BAD_REQUEST", {
			message: "External access requires an approved workspace",
		});
	}
	const consentId = await findConsentId(
		db,
		user.id,
		client.clientId,
		scope,
		external ? referenceId : undefined,
	);
	return consentId ? { consent_id: consentId } : {};
}

function storedJsonList(
	value: unknown,
	plainList: (value: string) => string[],
): string[] | undefined {
	if (Array.isArray(value)) {
		return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
	}
	if (typeof value !== "string") return undefined;
	try {
		const parsed: unknown = JSON.parse(value);
		if (parsed !== value) return storedJsonList(parsed, plainList);
	} catch {
		// Older rows can hold a plain value rather than JSON.
	}
	return plainList(value);
}

function storedScopeList(value: unknown): string[] | undefined {
	return storedJsonList(value, scopeList);
}

function storedResourceList(value: unknown): string[] | undefined {
	return storedJsonList(value, (resource) => (resource ? [resource] : []));
}

/**
 * OAuth's default is what the client already may use at the operator audience. Registration
 * stores the union of every linked resource, so the external-only scope always comes out.
 */
async function operatorDefaultScopes(db: Database, clientId: unknown): Promise<string[]> {
	if (typeof clientId === "string" && clientId) {
		const client = await db
			.select({ scopes: schema.oauthClient.scopes })
			.from(schema.oauthClient)
			.where(eq(schema.oauthClient.clientId, clientId))
			.get();
		const stored = storedScopeList(client?.scopes);
		if (stored) return stored.filter((scope) => scope !== EXTERNAL_MCP_SCOPE);
	}
	return OPERATOR_GRANT_SCOPES;
}

/**
 * Builds the Better Auth instance. Kept free of `cloudflare:workers` imports so the Better Auth
 * CLI can load it to generate the database schema.
 *
 * Workspaces are Better Auth organizations: the plugin owns members, roles and invitations.
 */
export function createAuth(config: AuthConfig) {
	// Whoever left or lost the role may have invitations out, which end with it.
	const membershipChanged = async (workspaceId: string, userId: string) => {
		await Promise.all([
			config.onMembershipChange?.(workspaceId, userId),
			endInvitationsWithoutInviter(config.db, workspaceId),
		]);
	};
	// Between a request's before and after hooks: what the change it asks for replaces, for the
	// audit log. A request made from the server, with no Request, goes without.
	const replacedBy = new WeakMap<Request, Replaced>();
	// Between a user deletion's before and after hooks: the workspaces they belonged to. Better
	// Auth hands both hooks the same user object (`deleteWithHooks`, 1.7), so it keys the note,
	// and a delete that fails or is vetoed after the before hook leaves nothing behind once that
	// object is gone.
	const workspacesOfDeletedUsers = new WeakMap<object, string[]>();
	const { mailer } = config;
	const endedSessions = new EndedSessions(
		async (userId, sessionIds) => config.onSessionsEnded?.(userId, sessionIds),
		config.runInBackground,
	);
	const oidcHooks = oidcDatabaseHooks(config.db);

	return betterAuth({
		secret: config.secret,
		baseURL: config.baseURL,
		database: databaseAdapter(config.db),
		verification: {
			// Track prunes ordinary verifications daily. An unfiltered bulk delete on lookup
			// would also erase a connection whose cleanup is waiting for the next sweep.
			disableCleanup: true,
			// Whoever holds a reset token holds the account, so a copy of the database or a backup
			// must not hold one. "hashed" keeps no prefix on purpose: Better Auth also looks a
			// token up under its plain identifier, and a hash stored under the prefix could be
			// sent back as a token. Migration 0022 ended the links stored before this.
			storeIdentifier: { default: "plain", overrides: { "reset-password:": "hashed" } },
		},
		telemetry: { enabled: false },
		// Where a return from GitHub or the provider goes when it fails with nothing to say where it
		// set out from: a state used already or never issued, or no state at all. Better Auth's own
		// page otherwise, which is not Track's and links to its documentation. The sign-in page
		// explains the code in words of its own (`sign-in-refusal.ts`). An agent's authorization that
		// is refused before its redirect address is known to be its own comes here too.
		onAPIError: { errorURL: SIGN_IN_PAGE },
		// Better Auth only turns its limiter on by itself when NODE_ENV is "production", which a
		// Worker never sets. Its built-in rules allow 3 sign-ins per 10 seconds per client. It
		// stays on in local dev too, so what works there works deployed.
		rateLimit: {
			enabled: true,
			...DEFAULT_AUTH_LIMIT,
			customRules: {
				// Each invitation can send an email, so admins get fewer than the default 100 per 10s.
				"/organization/invite-member": { window: 60, max: 20 },
				// Each workspace is a Durable Object; nobody needs more than a few a minute.
				"/organization/create": { window: 60, max: 10 },
				// Someone holding a stolen cookie would otherwise have a way to guess at the password.
				"/change-password": { window: 60, max: 5 },
				// Each rename is a write to every workspace someone is in.
				"/update-user": { window: 60, max: 10 },
			},
			...(config.rateLimitStorage && { customStorage: config.rateLimitStorage }),
		},
		advanced: {
			// Each query is a trip to the database's one primary from wherever the Worker runs, about
			// 240 ms from Tokyo. This reads a session and its person in one.
			database: { joins: true },
			ipAddress: {
				// Cloudflare sets this to the address it saw. Clients can add to X-Forwarded-For,
				// and Better Auth puts every request whose address it cannot trust in one bucket.
				ipAddressHeaders: ["cf-connecting-ip"],
			},
			// Only the attribute: `useSecureCookies` would also rename the cookies to `__Secure-...`,
			// which signs everyone out.
			...(config.secureCookies && { defaultCookieAttributes: { secure: true } }),
			// The cookie that ties a return from GitHub or the provider to the browser that left for
			// it. Better Auth gives it five minutes and the state it names ten (`state.mjs`, 1.7), so
			// someone who took six at the provider, signing up there with an emailed code, came back
			// to a sign-in that could not finish. The check is the same; the two now end together.
			cookies: { state: { attributes: { maxAge: OAUTH_STATE_LIFETIME_SECONDS } } },
			// Email goes out after the response. For password reset this also keeps the response
			// time the same whether or not the account exists.
			...(config.runInBackground && {
				backgroundTasks: { handler: config.runInBackground },
			}),
		},
		emailAndPassword: {
			enabled: true,
			// A reset is how someone takes an account back, so it ends every other session. That includes
			// the kind `docs/self-hosting.md` says to make by hand on a server with no email.
			revokeSessionsOnPasswordReset: true,
			...(mailer && {
				sendResetPassword: async ({ user, url }) => {
					await mailer.send({
						to: user.email,
						...passwordResetEmail({ url: passwordResetLink(url) }),
						allowance: "password-reset",
					});
				},
				// Without email no address is ever confirmed, so there this would say nothing.
				onPasswordReset: async ({ user }) => {
					if (!user.emailVerified) await endOtherWaysIn(config.db, user.id);
				},
			}),
		},
		socialProviders: config.github ? { github: config.github } : {},
		session: {
			additionalFields: {
				/** The provider's session this one came from, which its logout tokens name. */
				oidcSid: { type: "string", required: false, input: false, returned: false, index: true },
			},
		},
		disabledPaths: [
			// Returns every pending invitation to any member, ids included (see the hook below).
			// The app does not use it.
			"/organization/get-full-organization",
			// The JWT plugin's session-to-token exchange. Agents get tokens through OAuth instead.
			"/token",
			// The rest are offered to any session, and the app does not use them. A cookie may be stolen.
			// Takes a password away on a recent session alone, and deleting an account then asks for
			// none. Gateweave ID keeps it, and asks for the password there; see its passwordRemoval.
			"/unlink-account",
			// Say whether a password is right, faster than deleting an account lets anyone guess.
			"/verify-password",
			// An account keeps none of a provider's tokens, so these have nothing to give.
			"/get-access-token",
			"/refresh-token",
			"/account-info",
			"/list-accounts",
			// Hands over the tokens of someone's sessions.
			"/list-sessions",
			// Adds another way into the account, on a session alone. No page offers it, and signing in
			// links an account by itself where that is safe.
			"/link-social",
			// Agents register themselves, and no page manages what they registered or were granted.
			"/oauth2/create-client",
			"/oauth2/get-client",
			"/oauth2/get-clients",
			"/oauth2/update-client",
			"/oauth2/delete-client",
			"/oauth2/client/rotate-keys",
			"/oauth2/client/rotate-secret",
			"/oauth2/get-consent",
			"/oauth2/get-consents",
			"/oauth2/update-consent",
			"/oauth2/delete-consent",
		],
		emailVerification: mailer && {
			sendVerificationEmail: async ({ user, url }) => {
				await mailer.send({
					to: user.email,
					...verificationEmail({ url: confirmationLink(url) }),
				});
			},
			sendOnSignUp: true,
			expiresIn: VERIFICATION_LIFETIME_SECONDS,
		},
		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				// `ctx.request` is set by the router for HTTP requests and absent for direct
				// `auth.api` calls (better-call router.mjs; better-auth api/to-auth-endpoints.mjs).
				if (config.demo && ctx.request && DEMO_BLOCKED_PATHS.has(ctx.path)) {
					throw new APIError("FORBIDDEN", { message: "Not available in the demo" });
				}
				if (ctx.request && config.onAudit) {
					const replaced = await replacedFor(config.db, ctx.path, ctx.body);
					if (replaced) replacedBy.set(ctx.request, replaced);
				}
				if (ctx.path === "/oauth2/token") {
					await refuseInvalidExternalGrant(
						config.db,
						ctx.body as Record<string, unknown> | undefined,
						config.externalMcpResource,
						ctx.request,
					);
				}
				if (ctx.path === "/oauth2/authorize") {
					const input = (ctx.method === "POST" ? ctx.body : ctx.query) as
						| Record<string, unknown>
						| undefined;
					if (input) {
						const scopes = scopeList(input.scope);
						const resources =
							ctx.method === "POST"
								? ((await requestResourceValues(ctx.request, input)) ?? [])
								: resourceList(input.resource);
						refuseSeveralResources(resources);
						refuseMixedExternalScopes(scopes);
						refuseExternalScopeOutsideResource(scopes, resources, config.externalMcpResource);
						if (input.scope === undefined) {
							const defaultScopes = await operatorDefaultScopes(config.db, input.client_id);
							const withDefaultScope = { ...input, scope: defaultScopes.join(" ") };
							return {
								context:
									ctx.method === "POST" ? { body: withDefaultScope } : { query: withDefaultScope },
							};
						}
					}
				}
				if (ctx.path === "/update-user") return { context: { body: validRename(ctx.body) } };
				if (ctx.path === "/sign-up/email") {
					// Before Better Auth looks the address up, so that one with an account here is refused
					// in the same words as one without, and the answer says nothing about either.
					const email: unknown = ctx.body?.email;
					if (typeof email === "string" && !(await mayMakeAccount(config.db, email))) {
						throw APIError.from("FORBIDDEN", SIGN_UP_CLOSED);
					}
					return { context: { body: { name: validName(ctx.body?.name) } } };
				}
				// Whoever knew the old password may be why it is changing, and may be the one asking.
				if (ctx.path === "/change-password") {
					return { context: { body: { revokeOtherSessions: true } } };
				}
				if (ctx.path === "/organization/accept-invitation") {
					return refuseWithoutInviter(config.db, ctx.body);
				}
				if (ctx.path === "/organization/invite-member") {
					// Asking again for a pending invitation only renews it, sender and all. One that no
					// longer counts ends first, so that the address gets an invitation that does.
					const workspaceId: unknown = ctx.body?.organizationId;
					if (typeof workspaceId === "string" && (await sessionOf(ctx))) {
						await endInvitationsWithoutInviter(config.db, workspaceId);
					}
					return;
				}
				if (ctx.path !== "/organization/list-invitations") return;
				// Better Auth lets every member list invitations. Where accounts cannot verify their
				// email (a server without email), an invitation's id is enough to accept it with a
				// new account under the invited address, so only those who can invite see the ids.
				const session = await sessionOf(ctx);
				const organizationId: unknown =
					ctx.query?.organizationId ?? session?.session.activeOrganizationId;
				if (!session || typeof organizationId !== "string") return;
				const membership = await config.db
					.select({ role: schema.member.role })
					.from(schema.member)
					.where(
						and(
							eq(schema.member.organizationId, organizationId),
							eq(schema.member.userId, session.user.id),
						),
					)
					.get();
				if (membership && !canInvite(membership.role)) {
					throw new APIError("FORBIDDEN", { message: "Only admins can see invitations" });
				}
			}),
			after: createAuthMiddleware(async (ctx) => {
				// The request is over: the sessions it ended are reported together (see below).
				endedSessions.flush(ctx.context);
				if (config.onAudit && isAuditedPath(ctx.path)) {
					// The answer has been given: a session that cannot be read writes no row.
					const session = await getSessionFromCtx(ctx);
					const audited =
						session &&
						auditEventOf(ctx.path, ctx.context.returned, session.user.id, {
							body: ctx.body,
							replaced: ctx.request && replacedBy.get(ctx.request),
						});
					if (audited) {
						await ctx.context.runInBackgroundOrAwait(
							config.onAudit(audited.workspaceId, audited.event),
						);
					}
				}
				if (ctx.path === "/change-password") {
					await ctx.context.runInBackgroundOrAwait(
						tellOfChangedPassword(ctx.context.returned, mailer),
					);
					return;
				}
				// Leaving deletes the member row without calling `afterRemoveMember` (Better Auth
				// 1.7, organization/routes/crud-members.mjs), so the workspace is told here. The
				// endpoint answers with the member it removed, or with an error.
				if (ctx.path !== "/organization/leave") return;
				const left = v.safeParse(leftMember, ctx.context.returned);
				if (left.success) await membershipChanged(left.output.organizationId, left.output.userId);
			}),
		},
		databaseHooks: {
			account: oidcHooks.account,
			// Every Better Auth path that ends a session deletes its row through here, one by one
			// even when it ends many (`deleteManyWithHooks`, 1.7). Sync sockets outlive the request
			// that checked their session, so they are told, once the request is over and all
			// together. The hook gets the endpoint's context, whose `context` the after hook sees.
			session: {
				create: oidcHooks.session.create,
				delete: {
					before: oidcHooks.session.delete.before,
					after: async (session, context) => {
						endedSessions.add(context?.context ?? null, session.userId, session.id);
					},
				},
			},
			user: {
				create: {
					// A picture is fetched by the browser of everyone in someone's workspaces, so whoever
					// chooses its address learns who is looking and from where. The form sends none.
					//
					// Every way of making an account comes through here, so this is where a closed server
					// refuses one: GitHub, the provider, and whatever else is added later. Through the
					// provider, an owner who trusts it has had it keep its own list.
					before: async (user, context) => {
						const throughProvider = isProviderSignIn(context);
						const allowed = await mayMakeAccount(config.db, user.email, { throughProvider });
						if (!allowed) throw APIError.from("FORBIDDEN", SIGN_UP_CLOSED);
						// The database cannot see which sign-in this is, so it is handed a pass for the one
						// address, written only when the owner trusts the provider.
						if (throughProvider) await grantPass(config.db, user.email);
						return context?.path === "/sign-up/email" ? { data: { image: null } } : undefined;
					},
					// The pass is spent once the account exists.
					after: async (user) => {
						await dropPass(config.db, user.email);
					},
				},
				update: {
					after: async (user) => {
						await config.onUserUpdated?.(user.id);
					},
				},
				// Deleting a user takes their memberships with it by cascade, which no organization
				// hook sees, so their workspaces are noted first and told once the rows are gone.
				// Every Better Auth path that deletes a user goes through here.
				delete: {
					before: async (user) => {
						const rows = await config.db
							.select({ workspaceId: schema.member.organizationId })
							.from(schema.member)
							.where(eq(schema.member.userId, user.id))
							.all();
						workspacesOfDeletedUsers.set(
							user,
							rows.map((row) => row.workspaceId),
						);
					},
					after: async (user) => {
						const workspaceIds = workspacesOfDeletedUsers.get(user) ?? [];
						workspacesOfDeletedUsers.delete(user);
						await Promise.all(workspaceIds.map((id) => membershipChanged(id, user.id)));
					},
				},
			},
		},
		plugins: [
			...(config.allowPasswordTry
				? [
						passwordTries(config.allowPasswordTry, (person) =>
							tellOfSpentTries(person, mailer, config.allowSpentTriesEmail),
						),
					]
				: []),
			organization({
				// A demo visitor gets one sandbox, made by the server. More would each be a workspace
				// that the limits on sandboxes never counted.
				...(config.demo && {
					allowUserToCreateOrganization: (user: { email: string }) =>
						!user.email.endsWith(`@${VISITOR_DOMAIN}`),
				}),
				invitationExpiresIn: INVITATION_LIFETIME_SECONDS,
				// Proving the invited address is what makes an invitation safe to hold: without it,
				// anyone with the link can sign up under that address and join. Servers without
				// email cannot verify anyone, so there the list-invitations hook above guards the ids.
				requireEmailVerificationOnInvitation: Boolean(mailer),
				...(mailer && {
					sendInvitationEmail: async (
						{ id, email, organization, inviter, invitation },
						request,
					) => {
						// Invitations carry text the inviter chose to any address, from our domain. Only
						// people who proved they own their address send them, and only so many a day;
						// everyone else shares the link by hand, as before.
						if (!inviter.user.emailVerified) return;
						const origin = appOrigin(config.baseURL, request);
						if (!origin) return;
						// Counted here, so that what is skipped above uses nothing. One the mailer drops, as its
						// address got too many emails, still counts.
						if (
							config.allowInvitationEmail &&
							!(await config.allowInvitationEmail(inviter.user.id))
						) {
							console.warn("auth: invitation email skipped, daily limit reached");
							return;
						}
						await mailer.send({
							to: email,
							...invitationEmail({
								inviter: { name: inviter.user.name, email: inviter.user.email },
								workspace: organization.name,
								url: invitationLink(origin, id),
								expiresAt: new Date(invitation.expiresAt).getTime(),
							}),
						});
					},
				}),
				organizationHooks: {
					beforeCreateOrganization: async ({ organization, user }) => {
						await assertMayOwnAnother(config.db, user.id);
						assertSlug(organization.slug ?? "");
						refuseWebAddress(organization.name ?? "");
					},
					beforeUpdateOrganization: async ({ organization }) => {
						if (organization.slug) assertSlug(organization.slug);
						if (organization.name) refuseWebAddress(organization.name);
					},
					afterUpdateOrganization: async ({ organization }) => {
						if (organization?.slug) {
							await config.onWorkspaceRenamed?.(organization.id, organization.slug);
						}
					},
					afterCreateOrganization: async ({ organization, member }) => {
						await config.onWorkspaceCreated?.(organization.id);
						await membershipChanged(organization.id, member.userId);
					},
					afterAddMember: ({ organization, member }) =>
						membershipChanged(organization.id, member.userId),
					afterAcceptInvitation: ({ organization, member }) =>
						membershipChanged(organization.id, member.userId),
					afterUpdateMemberRole: ({ organization, member }) =>
						membershipChanged(organization.id, member.userId),
					afterRemoveMember: ({ organization, member }) =>
						membershipChanged(organization.id, member.userId),
					// The plugin deletes the members first, which the owner trigger would refuse. With the
					// workspace gone they follow by cascade, and the plugin finds nothing left to delete.
					// In one batch with the note that its data is still to be deleted, so none goes
					// without one ("Deleting a workspace" in docs/architecture.md).
					beforeDeleteOrganization: async ({ organization }) => {
						await config.db.batch([
							config.db
								.insert(schema.workspaceDeletion)
								.values({ workspaceId: organization.id, deletedAt: Date.now() })
								.onConflictDoNothing(),
							config.db
								.delete(schema.organization)
								.where(eq(schema.organization.id, organization.id)),
						]);
					},
					afterDeleteOrganization: async ({ organization }) => {
						await config.onWorkspaceDeleted?.(organization.id);
					},
				},
			}),
			agentMembers({
				db: config.db,
				onMembershipChange: membershipChanged,
				onAudit: config.onAudit,
			}),
			machineClients({ db: config.db }),
			...(config.externalMcpResource
				? [externalWorkspaceConsent({ db: config.db, secret: config.secret })]
				: []),
			deploymentPlugin({ db: config.db, providerName: config.oidc?.name }),
			confirmAddress(),
			deleteAccount({
				db: config.db,
				mailer: config.mailer,
				onAccountDeleted: config.onAccountDeleted,
				privacyPolicy: config.privacyPolicy,
			}),
			...(config.oidc ? oidcSignIn(config.db, config.oidc) : []),
			...(config.mcpResource
				? [
						// Signs access tokens; the MCP endpoint verifies them against its JWKS. Sessions
						// are not turned into JWTs: tokens come only from the OAuth flow.
						jwt({ disableSettingJwtHeader: true }),
						mcp({
							resource: config.mcpResource,
							...(config.externalMcpResource && {
								resources: [
									{
										identifier: config.mcpResource,
										allowedScopes: OPERATOR_GRANT_SCOPES,
									},
									{
										identifier: config.externalMcpResource,
										allowedScopes: ["openid", "offline_access", EXTERNAL_MCP_SCOPE],
									},
								],
								resourceSeedMode: "merge" as const,
								// Registration may link a client to both resources. Scope and resource policy still
								// decide what the person actually lets that client do at each one.
								clientRegistrationDefaultResources: [config.externalMcpResource],
							}),
							loginPage: "/login",
							consentPage: "/oauth/consent",
							...(config.externalMcpResource && {
								postLogin: {
									page: "/oauth/workspace",
									consentReferenceId: async ({ user, session, scopes }) => {
										refuseMixedExternalScopes(scopes);
										if (!scopes.includes(EXTERNAL_MCP_SCOPE)) return undefined;
										const reference = await externalWorkspaceReference(config.db, user.id, session);
										if (!reference) throw new Error("Choose a workspace for external access");
										return reference;
									},
									shouldRedirect: async ({ user, session, scopes, isContinuation }) => {
										refuseMixedExternalScopes(scopes);
										if (!scopes.includes(EXTERNAL_MCP_SCOPE)) return false;
										if (!isContinuation) return true;
										return !(await externalWorkspaceReference(config.db, user.id, session));
									},
								},
							}),
							scopes: [
								"openid",
								"profile",
								"email",
								"offline_access",
								MCP_SCOPE,
								...(config.externalMcpResource ? [EXTERNAL_MCP_SCOPE] : []),
							],
							// The resource server checks the exact approval an access token was issued under,
							// not just whatever approval the same client has now. Refresh tokens are deleted
							// with a consent, so the consent found while issuing is the one the grant stands on.
							extensions: [
								{ clientDiscovery: trackClientDiscovery(config.mcpClientMetadata) },
								{
									claims: {
										accessToken: async ({ user, client, scopes, resources, referenceId }) =>
											mcpAccessTokenClaims({
												db: config.db,
												externalMcpResource: config.externalMcpResource,
												user,
												client,
												scopes,
												resources,
												referenceId,
											}),
									},
								},
							],
							// MCP clients register themselves. Anyone can register a client, so the
							// consent page names where the grant will go, and consent is never skipped.
							allowDynamicClientRegistration: true,
							allowUnauthenticatedClientRegistration: true,
							clientRegistrationDefaultScopes: OPERATOR_GRANT_SCOPES,
							clientRegistrationAllowedScopes: config.externalMcpResource
								? [EXTERNAL_MCP_SCOPE]
								: [],
							// Some clients leave out application_type; infer it from the redirect URIs.
							clientRegistrationDefaultApplicationType: "infer",
						}),
					]
				: []),
			// Must stay last: forwards Set-Cookie headers from server-side auth calls.
			tanstackStartCookies(),
		],
	});
}

/** The request-local workspace the external consent hook pinned on this session object. */
function requestLocalExternalWorkspaceOf(session: unknown): unknown {
	const record = session as
		| { externalWorkspaceId?: unknown; session?: Record<string, unknown> }
		| undefined;
	return record?.externalWorkspaceId ?? record?.session?.externalWorkspaceId;
}

/** The request-local pinned workspace, when the person really belongs to it. Never the row's active workspace: without the consent hook's own value the request must fail closed. */
export async function externalWorkspaceReference(
	db: Database,
	userId: string,
	session: unknown,
): Promise<string | undefined> {
	const workspaceId = requestLocalExternalWorkspaceOf(session);
	if (typeof workspaceId !== "string" || !workspaceId) return undefined;
	const membership = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(and(eq(schema.member.organizationId, workspaceId), eq(schema.member.userId, userId)))
		.get();
	return membership ? workspaceId : undefined;
}

export type Auth = ReturnType<typeof createAuth>;

/** What a client may send to an auth path that has no rule of its own: Better Auth's default. */
export const DEFAULT_AUTH_LIMIT = { window: 10, max: 100 };

const SIGN_IN_PAGE = "/login";

/**
 * How long someone may take at GitHub or the provider before coming back: as long as Better Auth
 * keeps the state they left with (`generateGenericState` and `generateState`, 1.7).
 */
export const OAUTH_STATE_LIFETIME_SECONDS = 10 * 60;

export const INVITATION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

/** How long an emailed verification link works. */
export const VERIFICATION_LIFETIME_SECONDS = 24 * 60 * 60;

/**
 * Workspaces one person can own before no more can be made: far above what anyone runs, and each
 * is storage of its own. Those already owned, or handed over since, stay.
 */
export const OWNED_WORKSPACES_MAX = 20;

async function assertMayOwnAnother(db: Database, userId: string) {
	const memberships = await db
		.select({ role: schema.member.role })
		.from(schema.member)
		.where(eq(schema.member.userId, userId))
		.all();
	const owned = memberships.filter(({ role }) => toRole(role) === "owner").length;
	if (owned >= OWNED_WORKSPACES_MAX) {
		throw new APIError("FORBIDDEN", {
			message: `You own ${owned} workspaces, the most one account can. Delete one, or hand one over, to make another.`,
		});
	}
}

/** How many invitation emails one person can send in a day. More invitations still work as links. */
export const INVITATION_EMAILS_PER_DAY = 100;

/**
 * What the demo refuses over HTTP: everything that makes, signs in to or takes over an account.
 * The server creates visitors itself, and visitors never have a password to use.
 */
export const DEMO_BLOCKED_PATHS: ReadonlySet<string> = new Set([
	"/sign-up/email",
	"/sign-in/email",
	"/request-password-reset",
	"/change-email",
	"/change-password",
	"/update-user",
	"/delete-user",
	DELETE_ACCOUNT,
	CONFIRM_ADDRESS,
	READ_LINK,
	// Visitors own what they make, and the first of them may own the server. Closing sign-up would
	// leave the demo unable to make the next visitor's account.
	"/deployment/sign-up",
	"/deployment/trust-provider",
	"/deployment/allow/add",
	"/deployment/allow/remove",
]);

/** What `/organization/leave` answers with once someone has left. */
const leftMember = rejectArrays(v.object({ organizationId: v.string(), userId: v.string() }));

/** Owners and admins can invite, matching Better Auth's default access control. */
function canInvite(role: string) {
	return role.split(",").some((r) => r.trim() === "owner" || r.trim() === "admin");
}

/** Where links in email point: the pinned base URL, or the host the request came to. */
function appOrigin(baseURL: string | undefined, request: Request | undefined) {
	if (baseURL) return new URL(baseURL).origin;
	return request ? new URL(request.url).origin : undefined;
}

/** Workspace slugs are URL segments, so they must not collide with app routes. */
function assertSlug(slug: string) {
	const problem = slugProblem(slug);
	if (problem) throw new APIError("BAD_REQUEST", { message: problem });
}

/**
 * What a change to a member's role or to a workspace replaces, read before Better Auth makes it,
 * for the audit log. Undefined for any other path, or for a body that names nothing found.
 */
async function replacedFor(
	db: Database,
	path: string,
	body: unknown,
): Promise<Replaced | undefined> {
	if (path === "/organization/update-member-role") {
		const memberId = v.safeParse(rejectArrays(v.object({ memberId: v.string() })), body);
		if (!memberId.success) return undefined;
		const row = await db
			.select({ role: schema.member.role })
			.from(schema.member)
			.where(eq(schema.member.id, memberId.output.memberId))
			.get();
		return row && { role: row.role };
	}
	if (path === "/organization/update") {
		const target = v.safeParse(rejectArrays(v.object({ organizationId: v.string() })), body);
		if (!target.success) return undefined;
		const row = await db
			.select({ name: schema.organization.name, slug: schema.organization.slug })
			.from(schema.organization)
			.where(eq(schema.organization.id, target.output.organizationId))
			.get();
		return row && { name: row.name, slug: row.slug };
	}
	return undefined;
}
