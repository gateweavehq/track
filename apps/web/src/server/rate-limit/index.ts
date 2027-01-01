import { env } from "cloudflare:workers";
import { normalizeIP } from "@better-auth/core/utils/ip";
import { BAD_KEYS_PER_ADDRESS } from "@gateweave/track-protocol";
import type { BetterAuthRateLimitOptions } from "better-auth";
import { eq } from "drizzle-orm";
import { DEFAULT_AUTH_LIMIT, INVITATION_EMAILS_PER_DAY } from "../auth/config";
import { createDb, schema } from "../db";
import { countedAddress } from "../email/address";
import type { LimitedMailer, Mailer } from "../email/mailer";
import { configuredJurisdiction, objectsIn } from "../jurisdiction";
import { type Decision, LocalLimiter, type Rule } from "./gcra";

export { RateLimiter } from "./durable-object";

/**
 * Each auth rule also gets an hourly allowance of this many times its burst, so a client cannot
 * keep going by pacing itself to the short window: sign-in attempts are held to 60 an hour
 * instead of 3 every 10 seconds, which would be 1,080.
 */
export const HOURLY_MULTIPLE = 20;

/**
 * Emails one address can be sent that somebody else can ask for (a confirmation, an invitation,
 * a request's answer, and apart from those a password reset): 5 at once, refilling over an hour, within 10 that refill over a
 * day. Mails about the person's own account or workspace (`Email.own`) are not counted.
 */
export const EMAILS_PER_RECIPIENT: Rule[] = [
	{ window: 60 * 60, max: 5 },
	{ window: 24 * 60 * 60, max: 10 },
];

/**
 * Demo sandboxes one client network can open: 20 at once, refilling over an hour, within 100 a
 * day. Generous on purpose: carrier-grade NAT and offices put many visitors behind one IPv4
 * address, and a sandbox costs little.
 */
export const DEMO_STARTS_PER_ADDRESS: Rule[] = [
	{ window: 60 * 60, max: 20 },
	{ window: 24 * 60 * 60, max: 100 },
];

/**
 * Counts one demo sandbox against a client address. IPv6 addresses count per /64, the way
 * Better Auth keys its own limits, because one visitor can pick any address in their /64.
 */
export function limitDemoStarts(address: string): Promise<Decision> {
	return consumeDurably(
		`demo:${normalizeIP(address, { ipv6Subnet: 64 })}`,
		DEMO_STARTS_PER_ADDRESS,
	);
}

/**
 * Requests one client network can file through public request forms, across every workspace: 10
 * at once, refilling over an hour, within 30 a day. Turnstile stops bots; this stops a person
 * pasting the same complaint all afternoon.
 */
export const REQUESTS_PER_ADDRESS: Rule[] = [
	{ window: 60 * 60, max: 10 },
	{ window: 24 * 60 * 60, max: 30 },
];

const requestKey = (address: string) => `intake:${normalizeIP(address, { ipv6Subnet: 64 })}`;

/** Counts one request filed through a form against a client address, per /64 for IPv6. */
export function limitRequests(address: string): Promise<Decision> {
	return consumeDurably(requestKey(address), REQUESTS_PER_ADDRESS);
}

/**
 * Whether the address has a request left, using none. When that can't be asked, it says yes:
 * `limitRequests` still decides before anything is filed.
 */
export async function mayFileRequest(address: string): Promise<boolean> {
	try {
		const limiter = await limiterFor(requestKey(address));
		return (await limiter.peek(REQUESTS_PER_ADDRESS)).allowed;
	} catch (error) {
		console.error("rate limit: couldn't say what requests are left", error);
		return true;
	}
}

/**
 * Requests one sender can email to intake addresses, across every workspace, as through a form:
 * 10 at once, refilling over an hour, within 30 a day.
 */
export const EMAILED_REQUESTS_PER_SENDER: Rule[] = REQUESTS_PER_ADDRESS;

/**
 * Requests one team's intake address takes, whoever sends them: 60 at once, refilling over an
 * hour, within 300 a day. A sender's address costs nothing to change, so this caps a flood.
 */
export const EMAILED_REQUESTS_PER_TEAM: Rule[] = [
	{ window: 60 * 60, max: 60 },
	{ window: 24 * 60 * 60, max: 300 },
];

/**
 * Counts one emailed request against its sender and against the team's address. The sender is
 * the envelope's, which anyone can forge, so someone who knows an intake address can spend a real
 * sender's allowance; the cap on each team's address is what stops a flood. The sender's limit
 * only keeps one honest but noisy sender from filling an intake on their own.
 */
export async function limitEmailedRequests(sender: string, key: string): Promise<boolean> {
	const bySender = await consumeDurably(
		`intake-email:${sender.trim().toLowerCase()}`,
		EMAILED_REQUESTS_PER_SENDER,
	);
	if (!bySender.allowed) return false;
	return (await consumeDurably(`intake-email-team:${key}`, EMAILED_REQUESTS_PER_TEAM)).allowed;
}

/**
 * Replies one request takes by email: 10 at once, refilling over an hour, within 30 a day. Only
 * the address its decision went to may reply, so this caps one requester, or someone who forges
 * their address and knows the request's own address.
 */
export const EMAILED_REPLIES_PER_REQUEST: Rule[] = REQUESTS_PER_ADDRESS;

/**
 * Counts one emailed reply against its request. The gateway calls it only once the reply's key
 * and sender check out, so made-up addresses cost no one's allowance.
 */
export async function limitEmailedReplies(replyKey: string): Promise<boolean> {
	return (await consumeDurably(`intake-reply:${replyKey}`, EMAILED_REPLIES_PER_REQUEST)).allowed;
}

/**
 * Passwords one person's sessions can offer, from however many addresses: 10 at once, refilling over
 * an hour, within 30 that refill over a day. Someone who has forgotten theirs will have gone for a
 * reset long before this.
 */
export const PASSWORD_TRIES_PER_PERSON: Rule[] = [
	{ window: 60 * 60, max: 10 },
	{ window: 24 * 60 * 60, max: 30 },
];

/** Whether someone signed in as this person may offer another password, wherever from. */
export async function allowPasswordTry(userId: string): Promise<boolean> {
	const { allowed } = await consumeDurably(`password-try:${userId}`, PASSWORD_TRIES_PER_PERSON);
	return allowed;
}

/** Emails one person gets about those tries running out: one a day, since each says the same. */
export const SPENT_TRIES_EMAILS_PER_PERSON: Rule[] = [{ window: 24 * 60 * 60, max: 1 }];

/** Whether this person may be emailed about those tries running out. Counts this one if so. */
export async function allowSpentTriesEmail(userId: string): Promise<boolean> {
	const { allowed } = await consumeDurably(
		`password-tries-told:${userId}`,
		SPENT_TRIES_EMAILS_PER_PERSON,
	);
	return allowed;
}

/** Invitation emails one person can send: `INVITATION_EMAILS_PER_DAY`, refilling over a day. */
export const INVITATION_EMAILS_PER_PERSON: Rule[] = [
	{ window: 24 * 60 * 60, max: INVITATION_EMAILS_PER_DAY },
];

/**
 * The same for an account made within the last day: accounts cost nothing to make, and a new team
 * invites a handful of people. More invitations still work as links.
 */
export const INVITATION_EMAILS_PER_NEW_PERSON: Rule[] = [{ window: 24 * 60 * 60, max: 10 }];

const NEW_ACCOUNT_MS = 24 * 60 * 60 * 1000;

/** Today's allowance, unless the account is new. An age that cannot be read holds nobody back. */
async function invitationRules(userId: string): Promise<Rule[]> {
	try {
		const account = await createDb(env.DB)
			.select({ createdAt: schema.user.createdAt })
			.from(schema.user)
			.where(eq(schema.user.id, userId))
			.get();
		if (account && Date.now() - account.createdAt.getTime() < NEW_ACCOUNT_MS) {
			return INVITATION_EMAILS_PER_NEW_PERSON;
		}
	} catch (error) {
		console.error("rate limit: couldn't read how old an account is", error);
	}
	return INVITATION_EMAILS_PER_PERSON;
}

const invitationKey = (userId: string) => `invitation-email:${userId}`;

/** Whether this person may send another invitation by email. Counts this one if so. */
export async function allowInvitationEmail(userId: string): Promise<boolean> {
	const { allowed } = await consumeDurably(invitationKey(userId), await invitationRules(userId));
	return allowed;
}

/**
 * Whether this person has used up the day's invitation emails, using none, so that the members page
 * offers the link rather than saying an email is on its way. When that can't be asked, it says no.
 */
export async function invitationEmailsSpent(userId: string): Promise<boolean> {
	try {
		const limiter = await limiterFor(invitationKey(userId));
		return !(await limiter.peek(await invitationRules(userId))).allowed;
	} catch (error) {
		console.error("rate limit: couldn't say what invitation emails are left", error);
		return false;
	}
}

/**
 * Calls one client address can make to the connection endpoints (`/api/connect/exchange` and
 * `/api/connect/undo`), whatever they answer: 20 at once, refilling over an hour, within 100 that
 * refill over a day. A server finishing a connection makes one or two; the rest is someone
 * guessing codes, who gets nowhere in 32 random bytes but should not be left to try.
 */
export const CONNECT_CALLS_PER_ADDRESS: Rule[] = [
	{ window: 60 * 60, max: 20 },
	{ window: 24 * 60 * 60, max: 100 },
];

/**
 * Counts one call to a connection endpoint against a client address, per /64 for IPv6. A Worker's
 * address is its zone's (`countedByWhoSentIt`), which the caller has made of the request already.
 */
export function limitConnectCalls(address: string): Promise<Decision> {
	return consumeDurably(
		`connect:${normalizeIP(address, { ipv6Subnet: 64 })}`,
		CONNECT_CALLS_PER_ADDRESS,
	);
}

/**
 * Connections one person can approve: 10 at once, refilling over an hour, within 30 a day. Each
 * makes an agent member and a webhook, which Better Auth's own limit on making agents does not
 * count when the page makes them.
 */
export const CONNECT_APPROVALS_PER_PERSON: Rule[] = [
	{ window: 60 * 60, max: 10 },
	{ window: 24 * 60 * 60, max: 30 },
];

/** Counts one approval against the person who gives it. */
export async function allowConnectApproval(userId: string): Promise<boolean> {
	return (await consumeDurably(`connect-approval:${userId}`, CONNECT_APPROVALS_PER_PERSON)).allowed;
}

const local = new LocalLimiter();

/** Guessed or revoked status-board keys cost the sender before any lookup does (AGT-363). */
export function limitBadStatusKeys(address: string): Promise<Decision> {
	return consumeDurably(`bad-status-key:${normalizeIP(address, { ipv6Subnet: 64 })}`, [
		{ window: 3600, max: BAD_KEYS_PER_ADDRESS.hour },
		{ window: 86400, max: BAD_KEYS_PER_ADDRESS.day },
	]);
}

export function limitBadSourceKeys(address: string): Promise<Decision> {
	return consumeDurably(`bad-source-key:${normalizeIP(address, { ipv6Subnet: 64 })}`, [
		{ window: 3600, max: BAD_KEYS_PER_ADDRESS.hour },
		{ window: 86400, max: BAD_KEYS_PER_ADDRESS.day },
	]);
}

/**
 * Reads one external AI client can make through `/mcp/external`: 120 an hour and 600 a day with
 * one user's grant, and no more than 30 an hour or 180 a day against one workspace.
 */
export const EXTERNAL_MCP_CALLS_PER_CLIENT_USER: Rule[] = [
	{ window: 60 * 60, max: 120 },
	{ window: 24 * 60 * 60, max: 600 },
];
export const EXTERNAL_MCP_CALLS_PER_CLIENT_WORKSPACE: Rule[] = [
	{ window: 60 * 60, max: 30 },
	{ window: 24 * 60 * 60, max: 180 },
];

/**
 * Refused external calls are evidence, but a refused caller must not turn each repeated request
 * into another database write. The first refusal of each constant kind in a minute is audited;
 * the rest only consume the caller's existing request allowance. Kinds are fixed by the server,
 * never taken from a tool name or other attacker-controlled input.
 */
export const EXTERNAL_MCP_REFUSAL_AUDITS: Rule[] = [{ window: 60, max: 1 }];

/** Whether this refusal may write its audit row. Keys are scoped to the approved workspace. */
export async function allowExternalMcpRefusalAudit(
	clientId: string,
	userId: string,
	workspaceSlug: string,
	kind: "hidden-tool" | "rate-limit" | "workspace",
): Promise<boolean> {
	return (
		await consumeDurably(
			`external-mcp-refusal-audit:${clientId}:${userId}:${workspaceSlug}:${kind}`,
			EXTERNAL_MCP_REFUSAL_AUDITS,
		)
	).allowed;
}

/** Counts one external MCP tool call. Ids are hashed before they become object names. */
export async function allowExternalMcpCall(
	clientId: string,
	userId: string,
	workspaceSlug: string | null,
): Promise<boolean> {
	const byUser = await consumeDurably(
		`external-mcp-user:${clientId}:${userId}`,
		EXTERNAL_MCP_CALLS_PER_CLIENT_USER,
	);
	if (!byUser.allowed) return false;
	if (!workspaceSlug) return true;
	return (
		await consumeDurably(
			`external-mcp-workspace:${clientId}:${workspaceSlug}`,
			EXTERNAL_MCP_CALLS_PER_CLIENT_WORKSPACE,
		)
	).allowed;
}

/**
 * Emails one workspace sends in a day to people who filed a request, whatever their addresses. A
 * busy team decides a few requests a day; this leaves room for a day of clearing a backlog.
 */
export const REQUESTER_EMAILS_PER_WORKSPACE: Rule[] = [{ window: 24 * 60 * 60, max: 100 }];

/** Counts one email about a request's decision against its workspace. */
export async function allowRequesterEmail(workspaceId: string): Promise<boolean> {
	const key = `requester-email:${workspaceId}`;
	return (await consumeDurably(key, REQUESTER_EMAILS_PER_WORKSPACE)).allowed;
}

/**
 * Test deliveries one workspace's admins can ask for: setting a webhook up takes a handful, so 30
 * at once, refilling over an hour, within 100 a day.
 */
export const WEBHOOK_TESTS_PER_WORKSPACE: Rule[] = [
	{ window: 60 * 60, max: 30 },
	{ window: 24 * 60 * 60, max: 100 },
];

/** Counts one test delivery against its workspace. */
export function limitWebhookTests(workspaceId: string): Promise<Decision> {
	return consumeDurably(`webhook-test:${workspaceId}`, WEBHOOK_TESTS_PER_WORKSPACE);
}

const MEGABYTE = 1024 * 1024;

/**
 * Megabytes one person, or one agent, can upload in a day, in every workspace together: 2 GB.
 * Screenshots and documents come to tens of megabytes on a busy day, and one file is at most 25 MB.
 */
export const UPLOAD_MEGABYTES_PER_PERSON: Rule[] = [{ window: 24 * 60 * 60, max: 2048 }];

/** Counts one upload of `bytes`, by whole megabytes, against the person who makes it. */
export function limitUploads(userId: string, bytes: number): Promise<Decision> {
	const megabytes = Math.max(1, Math.ceil(bytes / MEGABYTE));
	return consumeDurably(`upload-mb:${userId}`, UPLOAD_MEGABYTES_PER_PERSON, megabytes);
}

/**
 * Demo sandboxes all visitors together can open: 600 at once, refilling over an hour. The clean-up
 * deletes up to 900 visitors an hour, so the demo never grows faster than it is cleared.
 */
export const DEMO_STARTS_IN_TOTAL: Rule[] = [{ window: 60 * 60, max: 600 }];

/** Counts one demo sandbox against the demo as a whole. */
export function limitAllDemoStarts(): Promise<Decision> {
	return consumeDurably("demo-total", DEMO_STARTS_IN_TOTAL);
}

/**
 * Better Auth's rate limit storage. Better Auth counts per client address and path. Paths with
 * a rule of their own (sign-in, sign-up, password reset, invitations, OAuth) are counted in a
 * Durable Object, so their limits hold across every isolate and location; in memory, each
 * isolate would give an attacker a fresh allowance. Everything else, mostly session checks,
 * keeps the default limit in this isolate, which costs nothing per request.
 */
export const authRateLimits: NonNullable<BetterAuthRateLimitOptions["customStorage"]> = {
	async consume(key, rule) {
		if (rule.window === DEFAULT_AUTH_LIMIT.window && rule.max === DEFAULT_AUTH_LIMIT.max) {
			return local.consume(key, [rule], Date.now());
		}
		return consumeDurably(`auth:${key}`, [
			rule,
			{ window: 60 * 60, max: rule.max * HOURLY_MULTIPLE },
		]);
	},
};

/**
 * Caps how many emails any one address gets, however many clients ask for them. Over the cap,
 * an email is dropped without telling the requester, as a reset for an unknown address is.
 */
export function limitRecipients(mailer: Mailer | undefined): LimitedMailer | undefined {
	if (!mailer) return undefined;
	return {
		async send(email) {
			if (email.own) {
				await mailer.send(email);
				return undefined;
			}
			const { allowed } = await consumeDurably(
				`${email.allowance ?? "email"}:${countedAddress(email.to)}`,
				EMAILS_PER_RECIPIENT,
			);
			if (!allowed) {
				console.warn("email: not sent, this address got too many emails recently");
				return "skipped";
			}
			await mailer.send(email);
			return undefined;
		},
	};
}

/**
 * The object that counts a key. Keys hold addresses, so they are hashed before they become Durable
 * Object names, which the dashboard can show. In the deployment's jurisdiction, like its
 * workspaces: counts in objects from before it start again there.
 */
async function limiterFor(key: string) {
	return objectsIn(env.RATE_LIMITER, configuredJurisdiction()).getByName(await sha256(key));
}

async function consumeDurably(key: string, rules: Rule[], cost = 1): Promise<Decision> {
	try {
		return await (await limiterFor(key)).consume(rules, cost);
	} catch (error) {
		// Counting in this isolate alone is weaker, but better than refusing everyone or no one.
		console.error("rate limit: Durable Object unavailable, counting in this isolate", error);
		return local.consume(key, rules, Date.now(), cost);
	}
}

async function sha256(text: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
