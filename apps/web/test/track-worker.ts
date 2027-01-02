import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { convertV4MiniflareOptions, Miniflare, type V4ModuleDefinition } from "miniflare";
import turnstileTestKeys from "../src/lib/turnstile-test-keys.json";

const app = resolve(import.meta.dirname, "..");
const serverDir = join(app, "dist/server");

interface BuiltConfig {
	compatibility_date: string;
	compatibility_flags?: string[];
}

/** One line the Worker wrote to its console. */
export interface WorkerLog {
	level: string;
	message: string;
}

/** What Track handed to its email binding. */
export interface SentEmail {
	from: string | { name: string; email: string };
	to: string;
	subject: string;
	text: string;
	html: string;
	headers?: Record<string, string>;
	replyTo?: string;
}

/** A request that reached the stand-in webhook receiver. */
export interface ReceivedWebhook {
	url: string;
	headers: Record<string, string>;
	body: string;
}

/** Stands in for webhook receivers: it answers 204 and keeps each request. */
export const RECEIVER_HOST = "hooks.test";

/** Stands in for Turnstile: a token of this value passes its challenge, and any other fails. */
export const TURNSTILE_PASS = "pass";
export const TURNSTILE_SITE_KEY = "0x4AAAAAAB1234567890abcd";
/** The host Turnstile's stand-in says each challenge was solved on, unless a test changes it. */
let TURNSTILE_HOSTNAME = "track.test";
/** Has Turnstile's stand-in say challenges were solved on another host, as a page elsewhere would. */
export function solveTurnstileOn(hostname: string): void {
	TURNSTILE_HOSTNAME = hostname;
}
/** The domain whose Email Routing sends every address to the Worker in tests. */
export const INTAKE_EMAIL_DOMAIN = "requests.track.test";
const TURNSTILE_HOST = "challenges.cloudflare.com";

/** The tests' GitHub App, which GitHub's stand-in in `outboundService` knows. */
export const GITHUB_APP = {
	slug: "track-test",
	clientId: "Iv1.track-test",
	clientSecret: "github-app-client-secret",
	webhookSecret: "github-app-webhook-secret",
};

/** An account an installation of the app is on, as GitHub describes it. */
export interface GitHubAccount {
	login: string;
	id: number;
	type: "User" | "Organization";
}

/** A person on GitHub, as the stand-in in `outboundService` answers for their user token. */
export interface GitHubPerson {
	/** Their user id, as `GET /user` gives it. */
	id: number;
	/** The installations `GET /user/installations` lists for them. */
	installations: { id: number; account: GitHubAccount | null }[];
	/** Their membership of organizations, by login, as `GET /user/memberships/orgs/{org}` gives it. */
	memberships?: Record<string, { state: "active" | "pending"; role: "admin" | "member" }>;
	/** Awaited before their installations are listed, so a test can line up two people. */
	hold?: () => Promise<void>;
}

const githubPeople = new Map<string, GitHubPerson>();

/**
 * The code GitHub hands back after `person` authorizes the app. GitHub's stand-in swaps it for a
 * token that answers as them.
 */
export function githubPersonCode(person: GitHubPerson): string {
	const code = `code-${randomBytes(8).toString("hex")}`;
	githubPeople.set(code, person);
	return code;
}

/** The organization `acme-<id>`, which installation `id` is on in `githubCode`. */
export function githubOrg(id: number): GitHubAccount {
	return { login: `acme-${id}`, id: 1000 + id, type: "Organization" };
}

/**
 * The code GitHub hands back after a person installs the app, for an admin of the organizations
 * the installations `ids` are on, `acme-<id>` each.
 */
export function githubCode(...ids: number[]): string {
	return githubPersonCode({
		id: 1,
		installations: ids.map((id) => ({ id, account: githubOrg(id) })),
		memberships: Object.fromEntries(
			ids.map((id) => [githubOrg(id).login, { state: "active", role: "admin" }]),
		),
	});
}

/** GitHub, for the app: an OAuth code becomes a token, and the token answers as its person. */
async function githubStandIn(request: Request, url: URL): Promise<Response | null> {
	if (url.host === "github.com" && url.pathname === "/login/oauth/access_token") {
		const { client_id, client_secret, code } = (await request.json()) as Record<string, string>;
		const known =
			client_id === GITHUB_APP.clientId &&
			client_secret === GITHUB_APP.clientSecret &&
			githubPeople.has(code ?? "");
		return Response.json(
			known
				? { access_token: `token-${code}`, token_type: "bearer" }
				: { error: "bad_verification_code" },
		);
	}
	if (url.host !== "api.github.com") return null;
	const code = /^Bearer token-(.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
	const person = code === undefined ? undefined : githubPeople.get(code);
	if (!person) return Response.json({ message: "Bad credentials" }, { status: 401 });
	if (url.pathname === "/user")
		return Response.json({ id: person.id, login: `person-${person.id}` });
	if (url.pathname === "/user/installations") {
		await person.hold?.();
		return Response.json({
			total_count: person.installations.length,
			installations: person.installations,
		});
	}
	const org = /^\/user\/memberships\/orgs\/([^/]+)$/.exec(url.pathname)?.[1];
	if (org !== undefined) {
		const login = decodeURIComponent(org);
		const membership = person.memberships?.[login];
		const account = person.installations.find((each) => each.account?.login === login)?.account;
		if (!membership || !account) return Response.json({ message: "Not Found" }, { status: 404 });
		return Response.json({
			...membership,
			organization: { login, id: account.id },
			user: { id: person.id },
		});
	}
	return Response.json({ message: "Not Found" }, { status: 404 });
}

/** The address Track sends from in tests. */
export const EMAIL_FROM = { name: "Gateweave Track", email: "track@track.test" };

/**
 * A caller that gives up: it passes a request to the last isolate through a service binding and aborts
 * after a moment, which cancels the request there as a client going away does in production. A client
 * hanging up on Miniflare does not.
 */
const IMPATIENT = `
export default {
	async fetch(request, env) {
		const target = new Request(new URL(request.url).searchParams.get("to"), request);
		try {
			return await env.TARGET.fetch(target, { signal: AbortSignal.timeout(300) });
		} catch {
			return new Response("Stopped waiting", { status: 504 });
		}
	},
};
`;

// The compressed body crosses Node's loopback connection before workerd restores the full request.
// This keeps an early 413 from closing that connection while Node is still uploading the body.
const LARGE_REQUEST = `
export default {
	async fetch(request, env) {
		const targetUrl = new URL(request.url).searchParams.get("to");
		if (!targetUrl) throw new Error("Missing target URL");
		const body = await new Response(request.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
		const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", body)))
			.map((byte) => byte.toString(16).padStart(2, "0")).join("");
		if (digest !== request.headers.get("x-test-body-sha256")) {
			throw new Error("Large request body changed in transit");
		}
		const headers = new Headers(request.headers);
		headers.delete("host");
		headers.delete("content-length");
		headers.delete("x-test-body-sha256");
		headers.set("content-length", String(body.byteLength));
		return env.TARGET.fetch(new Request(targetUrl, { method: request.method, headers, body }));
	},
};
`;

// Stands in for Cloudflare Email Service behind the EMAIL binding: `send` keeps each message,
// and a fetch lists them. It fails for addresses at mail-down.example.com.
const OUTBOX = `
import { WorkerEntrypoint } from "cloudflare:workers";
const sent = [];
export default class Outbox extends WorkerEntrypoint {
	async send(message) {
		if (message.to.endsWith("@mail-down.example.com")) throw new Error("Not sent");
		sent.push(message);
		return { messageId: crypto.randomUUID() };
	}
	async fetch() {
		return Response.json(sent);
	}
}
`;

// Reads a workspace's Durable Object over RPC, as the app's own Worker would, so tests can see
// what is stored in it (or that it has been emptied). GET /<workspaceId> returns its directory.
// POST /<workspaceId> applies {member, mutation} as that member, as a gateway would, and
// POST /<workspaceId>/rpc calls {method, args} on it.
const INSPECTOR = `
import { WorkerEntrypoint } from "cloudflare:workers";
export default class Inspector extends WorkerEntrypoint {
	async fetch(request) {
		const [id, rpc] = new URL(request.url).pathname.slice(1).split("/");
		if (rpc === "rpc") {
			const { method, args } = await request.json();
			// A method that returns nothing answers null.
			return Response.json((await this.env.WORKSPACE.getByName(id)[method](...args)) ?? null);
		}
		if (request.method === "POST") {
			const { member, mutation } = await request.json();
			const stub = this.env.WORKSPACE.getByName(id);
			return Response.json(await stub.mutate(member, "test", crypto.randomUUID(), mutation));
		}
		try {
			return Response.json(await this.env.WORKSPACE.getByName(id).directory());
		} catch (error) {
			// A destroyed workspace has lost its tables.
			return Response.json({ teams: [], labels: [], members: [], error: String(error) });
		}
	}
}
`;

// Stands in for Gateweave Backup: a Worker with a service binding to the app's Backup entrypoint,
// as a deployment's backup Worker has. POST /<method> calls it with the body's array as arguments,
// and answers {result} or {error}.
const BACKUP = `
export default {
	async fetch(request, env) {
		const method = new URL(request.url).pathname.slice(1);
		try {
			return Response.json({ result: await env.TRACK[method](...(await request.json())) });
		} catch (error) {
			return Response.json({ error: String(error?.message ?? error) });
		}
	},
};
`;

/** Every module of the built Worker. Its migrations are imported as text. */
function builtModules(): V4ModuleDefinition[] {
	const modules: V4ModuleDefinition[] = [];
	for (const file of readdirSync(serverDir, { recursive: true, encoding: "utf8" })) {
		const path = join(serverDir, file);
		if (file.endsWith(".js")) modules.push({ type: "ESModule", path });
		else if (file.endsWith(".sql")) modules.push({ type: "Text", path });
	}
	return modules;
}

/**
 * The built Worker in workerd, as deployed: D1 migrated, one Durable Object per workspace, and
 * served at `origin` without a network. Requests go in through `fetch`.
 *
 * Every outbound request fails, the way a deployed Worker's request to its own hostname does.
 * Track needs no outside service for sign-in or MCP, so code that only works because local dev
 * can reach itself fails here instead of in production. Email is on, and lands in `emails()`.
 * Webhooks may point at `RECEIVER_HOST`, whose requests land in `received`. Turnstile is set up,
 * and its stand-in passes the token `TURNSTILE_PASS` only. Email Routing sends every address at
 * `INTAKE_EMAIL_DOMAIN` to the Worker, through `email`.
 *
 * `vars` sets more of its configuration, such as `ATTACHMENT_QUOTA_MB`. `isolateVars[i]` adds to
 * it for copy `i` alone, as a deployment's old and new versions would differ while both run.
 *
 * With `isolates` above 1, more copies of the Worker share the database and Durable Objects but
 * nothing in memory, as isolates in production do. `fetchIn` reaches a given one.
 */
export async function startTrack(
	origin: string,
	{
		isolates = 1,
		demo = false,
		withoutDatabase = false,
		withoutSecret = false,
		vars = {},
		isolateVars = [],
		outbound: standIn,
		connectBoundary,
		clientMetadataTransport,
	}: {
		isolates?: number;
		connectBoundary?: (step: string, id: string) => Promise<boolean>;
		clientMetadataTransport?: (request: Request) => Promise<Response>;
		demo?: boolean;
		/** What a branch's Preview lacks. */
		withoutDatabase?: boolean;
		withoutSecret?: boolean;
		vars?: Record<string, string>;
		isolateVars?: Record<string, string>[];
		/** Answers the Worker's outbound requests it recognizes, as a stand-in for that service. */
		outbound?: (request: Request, url: URL) => Promise<Response | undefined>;
	} = {},
) {
	const config = JSON.parse(readFileSync(join(serverDir, "wrangler.json"), "utf8")) as BuiltConfig;
	const outbound: string[] = [];
	const received: ReceivedWebhook[] = [];
	const logs: WorkerLog[] = [];
	const modules = builtModules();
	if (connectBoundary)
		modules.unshift({
			type: "ESModule",
			path: join(serverDir, "connect-test.js"),
			contents: readFileSync(join(import.meta.dirname, "connect-workspace.mjs"), "utf8"),
		});
	const secret = randomBytes(32).toString("base64url");
	const names = Array.from({ length: isolates }, (_, i) => (i === 0 ? "track" : `track-${i + 1}`));
	// Miniflare 5 still takes its documented v4 options through this converter.
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			// Lets `email` hand the Worker a message, as Email Routing would.
			unsafeTriggerHandlers: true,
			// Keep what the Worker logs for `logs`, and still show it as Miniflare would.
			handleStructuredLogs: (log) => {
				logs.push(log);
				console.error(`[worker ${log.level}] ${log.message}`);
			},
			workers: [
				...names.map((name, index) => ({
					name,
					// Requests go to the first copy unless their host is another copy's route.
					routes: index === 0 ? [] : [`${name}.test/*`],
					modules,
					modulesRoot: serverDir,
					compatibilityDate: config.compatibility_date,
					compatibilityFlags: config.compatibility_flags,
					bindings: {
						...(withoutSecret ? {} : { BETTER_AUTH_SECRET: secret }),
						BETTER_AUTH_URL: origin,
						// The demo deployment has no email binding and no sender.
						...(demo
							? { TRACK_DEMO: "1" }
							: {
									EMAIL_FROM: `${EMAIL_FROM.name} <${EMAIL_FROM.email}>`,
									TURNSTILE_SITE_KEY,
									TURNSTILE_SECRET_KEY: "turnstile-test-secret",
									INTAKE_EMAIL_DOMAIN,
									GITHUB_APP_SLUG: GITHUB_APP.slug,
									GITHUB_APP_CLIENT_ID: GITHUB_APP.clientId,
									GITHUB_APP_CLIENT_SECRET: GITHUB_APP.clientSecret,
									GITHUB_APP_WEBHOOK_SECRET: GITHUB_APP.webhookSecret,
								}),
						...vars,
						...isolateVars[index],
					},
					// Nor any bucket for attached files.
					...(!demo && {
						serviceBindings: {
							EMAIL: "outbox",
							...(clientMetadataTransport && {
								MCP_CIMD_TRANSPORT: clientMetadataTransport,
							}),
							...(connectBoundary && {
								connectBoundary: async (request: Request) => {
									const proceed = await connectBoundary(
										new URL(request.url).pathname.slice(1),
										await request.text(),
									);
									return new Response(null, { status: proceed ? 204 : 503 });
								},
							}),
						},
						r2Buckets: { FILES: "track-files" },
					}),
					d1Databases: { [withoutDatabase ? "UNBOUND_DB" : "DB"]: "track-test" },
					// Every copy uses the first one's Durable Objects.
					durableObjects: {
						WORKSPACE: { className: "WorkspaceDO", useSQLite: true, scriptName: names[0] },
						RATE_LIMITER: { className: "RateLimiter", useSQLite: true, scriptName: names[0] },
					},
					outboundService: async (request: Request) => {
						const url = new URL(request.url);
						const answered = await standIn?.(request, url);
						if (answered) return answered;
						if (url.host === TURNSTILE_HOST && url.pathname === "/turnstile/v0/siteverify") {
							const form = new URLSearchParams(await request.text());
							const secret = form.get("secret");
							if (secret === turnstileTestKeys.alwaysFail.secretKey) {
								return Response.json({ success: false, "error-codes": ["invalid-input-response"] });
							}
							if (secret === turnstileTestKeys.timeoutOrDuplicate.secretKey) {
								return Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] });
							}
							if (secret === turnstileTestKeys.alwaysPass.secretKey) {
								// Cloudflare's always-pass secret still requires the submitted response token, and
								// its dummy token names example.com rather than the page's host.
								return Response.json({
									success: Boolean(form.get("response")),
									hostname: "example.com",
								});
							}
							const success =
								secret === "turnstile-test-secret" && form.get("response") === TURNSTILE_PASS;
							// Turnstile names the host the challenge was solved on.
							return Response.json({ success, hostname: TURNSTILE_HOSTNAME });
						}
						const github = await githubStandIn(request, url);
						if (github) return github;
						if (url.host === RECEIVER_HOST) {
							received.push({
								url: request.url,
								headers: Object.fromEntries(request.headers),
								body: await request.text(),
							});
							return new Response(null, { status: 204 });
						}
						outbound.push(request.url);
						return new Response("Outbound requests are blocked in this test", { status: 502 });
					},
				})),
				{
					name: "inspector",
					modules: true,
					script: INSPECTOR,
					routes: ["inspector.test/*"],
					compatibilityDate: config.compatibility_date,
					durableObjects: {
						WORKSPACE: { className: "WorkspaceDO", useSQLite: true, scriptName: names[0] },
					},
				},
				{
					name: "impatient",
					modules: true,
					script: IMPATIENT,
					routes: ["impatient.test/*"],
					compatibilityDate: config.compatibility_date,
					serviceBindings: { TARGET: names[names.length - 1] as string },
				},
				{
					name: "large-request",
					modules: true,
					script: LARGE_REQUEST,
					routes: ["large-request.test/*"],
					compatibilityDate: config.compatibility_date,
					serviceBindings: { TARGET: names[0] as string },
				},
				{
					name: "outbox",
					modules: true,
					script: OUTBOX,
					routes: ["outbox.test/*"],
					compatibilityDate: config.compatibility_date,
				},
				{
					name: "backup",
					modules: true,
					script: BACKUP,
					routes: ["backup.test/*"],
					compatibilityDate: config.compatibility_date,
					serviceBindings: { TRACK: { name: names[0] as string, entrypoint: "Backup" } },
				},
			],
		}),
	);

	const db = await mf.getD1Database(withoutDatabase ? "UNBOUND_DB" : "DB");
	const migrations = join(app, "migrations");
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		const statements = readFileSync(join(migrations, file), "utf8")
			.split("--> statement-breakpoint")
			.map((statement) => statement.trim())
			.filter(Boolean);
		await db.batch(statements.map((statement) => db.prepare(statement)));
	}

	/** A `fetch` that reaches one copy of the Worker directly. Redirects are returned. */
	async function fetchIn(
		isolate: number,
		input: string | URL | Request,
		init?: RequestInit,
	): Promise<Response> {
		const name = names[isolate];
		if (!name) throw new Error(`There are only ${names.length} isolates`);
		const request = new Request(input, init);
		const url = new URL(request.url);
		if (isolate > 0) url.host = `${name}.test`;
		const response = await mf.dispatchFetch(url, {
			method: request.method,
			headers: [...request.headers],
			body: request.body ? await request.arrayBuffer() : undefined,
			redirect: "manual",
		});
		const headers = new Headers();
		for (const [name, value] of response.headers) {
			if (name !== "set-cookie") headers.append(name, value);
		}
		for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
		const empty = response.status === 204 || response.status === 304;
		return new Response(empty ? null : await response.arrayBuffer(), {
			status: response.status,
			headers,
		});
	}

	return {
		/** The Worker's `BETTER_AUTH_SECRET`, for tests that sign what the app signs with it. */
		authSecret: secret,
		/** A `fetch` that reaches the Worker directly. Redirects are returned, not followed. */
		fetch: (input: string | URL | Request, init?: RequestInit) => fetchIn(0, input, init),
		fetchIn,
		/** Sends an oversized request after restoring its exact bytes inside workerd. */
		fetchLarge: (
			url: string,
			init: { method: "POST" | "PUT"; headers: HeadersInit; body: string | Uint8Array },
		) => {
			const body = typeof init.body === "string" ? Buffer.from(init.body, "utf8") : init.body;
			const headers = new Headers(init.headers);
			headers.set("x-test-body-sha256", createHash("sha256").update(body).digest("hex"));
			return mf.dispatchFetch(`http://large-request.test/?to=${encodeURIComponent(url)}`, {
				method: init.method,
				headers: [...headers],
				body: gzipSync(body),
			});
		},
		/** Sends a request to the last isolate from a caller that stops waiting after a moment. */
		fetchAndStopWaiting: (url: string, init: RequestInit) =>
			mf.dispatchFetch(`http://impatient.test/?to=${encodeURIComponent(url)}`, {
				method: init.method,
				headers: [...new Headers(init.headers)],
				body: init.body as string,
			}),
		/**
		 * Opens a WebSocket to the Worker, as a browser would, with `headers` on the handshake.
		 * Resolves to the open socket, or to the status that refused it.
		 */
		async socket(url: string, headers: Record<string, string>) {
			const response = await mf.dispatchFetch(url, {
				headers: { ...headers, upgrade: "websocket" },
			});
			const ws = response.webSocket;
			if (!ws) return { status: response.status, ws: null };
			ws.accept();
			return { status: response.status, ws };
		},
		/** URLs the Worker tried to fetch from outside, other than webhooks to the receiver. */
		outbound,
		/** Webhook deliveries to `RECEIVER_HOST`, oldest first. */
		received,
		/** Everything the Worker has logged so far, oldest first. */
		logs,
		/** Every email sent so far, oldest first. Email goes out after the response. */
		async emails(): Promise<SentEmail[]> {
			const response = await mf.dispatchFetch("http://outbox.test/");
			return (await response.json()) as SentEmail[];
		},
		/** The keys in the bucket of attached files that start with `prefix`. */
		async fileKeys(prefix: string): Promise<string[]> {
			// Miniflare's bucket type mangles list() outside the Workers types; this is all we use.
			const bucket = (await mf.getR2Bucket("FILES", names[0])) as unknown as {
				list(options: { prefix: string }): Promise<{ objects: { key: string }[] }>;
			};
			return (await bucket.list({ prefix })).objects.map((object) => object.key);
		},
		/**
		 * Writes an object into the bucket of attached files directly, as nothing in the app may:
		 * a file stored before digests were kept, or one changed behind an address's back.
		 */
		async putFile(key: string, bytes: Uint8Array, type: string, metadata: Record<string, string>) {
			const bucket = (await mf.getR2Bucket("FILES", names[0])) as unknown as {
				put(
					key: string,
					value: Uint8Array,
					options: {
						httpMetadata: { contentType: string };
						customMetadata: Record<string, string>;
					},
				): Promise<unknown>;
			};
			await bucket.put(key, bytes, {
				httpMetadata: { contentType: type },
				customMetadata: metadata,
			});
		},
		/** The custom metadata of an object in the bucket of attached files, or null. */
		async fileMetadata(key: string): Promise<Record<string, string> | null> {
			const bucket = (await mf.getR2Bucket("FILES", names[0])) as unknown as {
				head(key: string): Promise<{ customMetadata?: Record<string, string> } | null>;
			};
			const object = await bucket.head(key);
			return object ? (object.customMetadata ?? {}) : null;
		},
		/** Runs the Worker's Cron Trigger once, as Cloudflare would. */
		async runScheduled(now = Date.now()) {
			// Miniflare's Fetcher type leaves out the scheduled() workerd adds to every Worker stub.
			const worker = (await mf.getWorker(names[0])) as unknown as {
				scheduled(event: { cron: string; scheduledTime: Date }): Promise<unknown>;
			};
			await worker.scheduled({ cron: "*/30 * * * *", scheduledTime: new Date(now) });
		},
		/** A workspace's teams and members as its Durable Object holds them now. */
		async directory(workspaceId: string): Promise<{ teams: unknown[]; members: unknown[] }> {
			const response = await mf.dispatchFetch(`http://inspector.test/${workspaceId}`);
			return (await response.json()) as { teams: unknown[]; members: unknown[] };
		},
		/**
		 * Applies a mutation in a workspace's Durable Object as `member`, the way the gateways do
		 * after checking membership, for state a test needs before the part it is about.
		 */
		async mutate(
			workspaceId: string,
			member: { id: string; name: string; email: string; image: string | null; role: string },
			mutation: { name: string; args: object },
		): Promise<{ ok: boolean }> {
			const response = await mf.dispatchFetch(`http://inspector.test/${workspaceId}`, {
				method: "POST",
				body: JSON.stringify({ member, mutation }),
			});
			return (await response.json()) as { ok: boolean };
		},
		/** Calls a method of a workspace's Durable Object, as a gateway would. */
		async rpc<T>(workspaceId: string, method: string, ...args: unknown[]): Promise<T> {
			const response = await mf.dispatchFetch(`http://inspector.test/${workspaceId}/rpc`, {
				method: "POST",
				body: JSON.stringify({ method, args }),
			});
			return (await response.json()) as T;
		},
		/**
		 * Hands the Worker an email, as Email Routing would, and says whether it took it or refused
		 * it, with the reason it gave.
		 */
		async email(
			from: string,
			to: string,
			raw: string,
		): Promise<{ outcome: string; rejectReason?: string }> {
			const params = new URLSearchParams({ from, to });
			const response = await mf.dispatchFetch(`http://localhost/cdn-cgi/local/email?${params}`, {
				method: "POST",
				body: raw,
			});
			// Miniflare answers in words: 200 when the Worker took it, 400 with its reason otherwise.
			const text = await response.text();
			const rejected = /^Worker rejected email with the following reason: (.*)$/s.exec(text);
			if (rejected) return { outcome: "rejected", rejectReason: rejected[1] };
			if (response.ok) return { outcome: "ok" };
			throw new Error(`The email handler failed: ${text}`);
		},
		/**
		 * Calls the app's Backup entrypoint as Gateweave Backup's Worker would, through its service
		 * binding: what the method returned, or the message of what it threw.
		 */
		async backup<T>(method: "objects" | "read", ...args: unknown[]) {
			const response = await mf.dispatchFetch(`http://backup.test/${method}`, {
				method: "POST",
				body: JSON.stringify(args),
			});
			return (await response.json()) as { result?: T; error?: string };
		},
		/** The D1 database, for setting up state the app has no endpoint for. */
		db,
		dispose: () => mf.dispose(),
	};
}
