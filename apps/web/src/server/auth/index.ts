import { env, waitUntil } from "cloudflare:workers";
import { legalLinks } from "#/server/legal";
import { readText } from "../body";
import { createDb } from "../db";
import { demoEnabled } from "../demo/mode";
import { mailer } from "../email";
import { forgetInWorkspaces } from "../erasure";
import { pushMembership } from "../membership-sync";
import {
	allowInvitationEmail,
	allowPasswordTry,
	allowSpentTriesEmail,
	authRateLimits,
} from "../rate-limit";
import { finishWorkspaceDeletion } from "../workspace-deletion";
import { relinkWorkspace } from "../workspace-relink";
import {
	endSessionsEverywhere,
	placeNewWorkspace,
	reportAudit,
	syncUserEverywhere,
} from "../workspaces";
import { createAuth } from "./config";
import { signedExternalWorkspaceName } from "./external-consent";
import { countedByWhoSentIt } from "./workers-address";

export const db = createDb(env.DB);

const baseURL = env.BETTER_AUTH_URL || undefined;

/**
 * The MCP endpoint's canonical URL. Agents' tokens are bound to it, so it exists only when the
 * base URL is pinned rather than inferred from each request.
 */
export const mcpResource = baseURL ? new URL("/mcp", baseURL).href : undefined;

/** The read-only external façade's canonical URL. Staging-only until the client matrix passes. */
export const externalMcpResource =
	baseURL && env.EXTERNAL_MCP === "1" ? new URL("/mcp/external", baseURL).href : undefined;

/** Gateweave ID's issuer. Machine tokens are off while unset. */
export const idIssuer = env.ID_ISSUER || undefined;

/** The app's origin: the pinned base URL's, or else the request's. */
export function appOrigin(request: Request): string {
	return new URL(baseURL ?? request.url).origin;
}

/** The public demo has no sign-in to offer: the server makes its visitors' accounts. */
const oidc =
	env.OIDC_ISSUER && env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET && !demoEnabled()
		? {
				issuer: env.OIDC_ISSUER,
				clientId: env.OIDC_CLIENT_ID,
				clientSecret: env.OIDC_CLIENT_SECRET,
				name: env.OIDC_PROVIDER_NAME || "single sign-on",
			}
		: undefined;

let kept: ReturnType<typeof buildAuth> | undefined;

/**
 * The Better Auth instance this isolate keeps, built on first use and kept once its setup has
 * finished. Better Auth starts resolving its context as soon as it is created, and the oauth-provider
 * plugin queries D1 while doing so (it seeds `oauth_resource`). workerd forbids I/O in global scope,
 * so building at module load logs an error on every cold start. It also settles a promise only in the
 * request that made it: kept any earlier, an instance whose request was cancelled during its setup
 * would fail every later one. Until one is ready, each caller gets its own.
 */
export function getAuth() {
	if (kept) return kept;
	const made = buildAuth();
	made.$context.then(
		() => {
			kept ??= made;
		},
		// Whoever uses it is told why its setup failed. The next caller tries again.
		() => {},
	);
	return made;
}

/** The workspace named by a signed external authorization query, or null when invalid. */
export async function externalWorkspaceNameOf(
	oauthQuery: string,
	userId: string,
): Promise<string | null> {
	if (!externalMcpResource) return null;
	try {
		return await signedExternalWorkspaceName(db, env.BETTER_AUTH_SECRET, userId, oauthQuery);
	} catch {
		return null;
	}
}

function buildAuth() {
	const metadataTransport = env.MCP_CIMD_TRANSPORT;
	return createAuth({
		db,
		secret: env.BETTER_AUTH_SECRET,
		baseURL,
		// A deployed Worker answers over HTTPS. Local dev has no certificate.
		secureCookies: !baseURL && !import.meta.env.DEV,
		mcpResource,
		externalMcpResource,
		mcpClientMetadata: {
			advertise: env.MCP_CIMD_ADVERTISE === "1",
			clientIds: env.MCP_CIMD_CLIENT_IDS,
			fetchResource:
				typeof metadataTransport?.fetch === "function"
					? (request) => metadataTransport.fetch(request)
					: undefined,
		},
		github:
			env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
				? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
				: undefined,
		oidc,
		// Membership lives in D1; each workspace's Durable Object keeps a replica for authorization
		// and for showing members to clients. A push that fails is noted, and the daily run repeats it.
		onMembershipChange: (workspaceId, userId) =>
			logFailure(pushMembership(db, workspaceId, userId), "membership sync"),
		onUserUpdated: (userId) => logFailure(syncUserEverywhere(db, userId), "profile sync"),
		// A socket this misses still closes when its session would have run out.
		onSessionsEnded: (userId, sessionIds) =>
			logFailure(endSessionsEverywhere(db, userId, sessionIds), "closing ended sessions' sockets"),
		// Before anything reaches the new workspace's object, which reaching it makes. One missed is
		// made outside the deployment's jurisdiction, and the daily run moves it.
		onWorkspaceCreated: (workspaceId) =>
			logFailure(placeNewWorkspace(db, workspaceId), "placing a new workspace"),
		// Nobody can reach the object or the files once the membership is gone, so their deletion need
		// not hold up the response, however many files there are. The note written with the deletion
		// keeps it until they are gone, and the daily run finishes one that fails.
		onWorkspaceDeleted: async (workspaceId) => {
			waitUntil(logFailure(finishWorkspaceDeletion(db, workspaceId), "workspace deletion"));
		},
		// What this misses stays noted, and the daily cron asks again.
		privacyPolicy: legalLinks()?.privacy,
		onAccountDeleted: (userId) =>
			logFailure(forgetInWorkspaces(db, userId), "forgetting a deleted account"),
		// One that fails is noted, and the daily run tells the workspace again.
		onWorkspaceRenamed: (workspaceId, slug) =>
			logFailure(relinkWorkspace(db, workspaceId, slug), "workspace rename"),
		// The change is made; an event that does not arrive is lost, and said so in the logs.
		onAudit: (workspaceId, event) => logFailure(reportAudit(db, workspaceId, event), "audit log"),
		demo: demoEnabled(),
		mailer: demoEnabled() ? undefined : mailer,
		runInBackground: waitUntil,
		rateLimitStorage: authRateLimits,
		allowPasswordTry,
		allowSpentTriesEmail,
		allowInvitationEmail,
	});
}

/**
 * Everything from outside reaches Better Auth through here, because its handler counts a request
 * first of all, before anything in it can step in.
 */
export async function handleAuthRequest(request: Request): Promise<Response> {
	const sized = await checkedRegistrationBody(await countedByWhoSentIt(request));
	if (sized instanceof Response) return sized;
	const checked = await checkedAuthorizeBody(sized);
	return checked instanceof Response ? checked : getAuth().handler(checked);
}

/**
 * What a client registration may send. A tool's registration is a name and a few addresses, a few
 * kilobytes at most, and every accepted one is a row in the database.
 */
export const MAX_REGISTRATION_BYTES = 16 * 1024;

/** Reads a registration itself, so that one over the size is refused before it is parsed or stored. */
async function checkedRegistrationBody(request: Request): Promise<Request | Response> {
	const { pathname } = new URL(request.url);
	if (request.method !== "POST" || !/^\/api\/auth\/oauth2\/register\/*$/.test(pathname)) {
		return request;
	}
	const body = await readText(request, MAX_REGISTRATION_BYTES);
	if (body !== null) return new Request(request, { body });
	const message = "A client registration can be at most 16 KB";
	return Response.json(
		{ error: "invalid_client_metadata", error_description: message, message },
		{ status: 413 },
	);
}

/**
 * Better Auth parses a form POST before its hooks run, which collapses repeated keys. Refuse
 * repeated OAuth audiences at the public boundary, where the one body can still be read exactly.
 */
async function checkedAuthorizeBody(request: Request): Promise<Request | Response> {
	const url = new URL(request.url);
	const type = request.headers.get("content-type")?.toLowerCase() ?? "";
	if (
		request.method !== "POST" ||
		url.pathname !== "/api/auth/oauth2/authorize" ||
		!type.includes("application/x-www-form-urlencoded")
	) {
		return request;
	}
	const body = await request.text();
	const replay = () => new Request(request, { body });
	const resources = new URLSearchParams(body).getAll("resource").filter(Boolean);
	if (resources.length <= 1) return replay();
	return Response.json(
		{
			error: "invalid_target",
			error_description: "OAuth requests accept exactly one resource",
			message: "OAuth requests accept exactly one resource",
		},
		{ status: 400 },
	);
}

const PROVIDER_LOGOUT = "/api/auth/backchannel-logout/";

/**
 * Takes a POST for Better Auth. A provider waits only so long for the answer to a logout token, and
 * its giving up would cancel the request, leaving someone signed in to Track after signing out there.
 * So a logout is seen through once it has arrived, and read first, while the sender is still there.
 */
export async function postToAuth(request: Request): Promise<Response> {
	if (!new URL(request.url).pathname.startsWith(PROVIDER_LOGOUT)) {
		return handleAuthRequest(request);
	}
	const arrived = new Request(request.url, {
		method: "POST",
		headers: request.headers,
		body: await request.arrayBuffer(),
	});
	const answer = handleAuthRequest(arrived);
	waitUntil(answer);
	return answer;
}

export const githubEnabled = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);

export const emailEnabled = Boolean(mailer) && !demoEnabled();

/** What the sign-in page calls the OpenID Connect provider, if there is one. */
export const oidcProviderName = oidc?.name ?? null;

async function logFailure(work: Promise<unknown>, what: string) {
	try {
		await work;
	} catch (error) {
		console.error(`auth: ${what} failed`, error);
	}
}
