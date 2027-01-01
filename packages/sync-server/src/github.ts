import {
	type ActivitySource,
	cleanText,
	GITHUB_ACTOR_ID,
	type GitHubConnection,
	isClosedCategory,
	liveStatuses,
	MAX_GITHUB_CONNECTIONS,
	type PullRequestState,
	type WebhookActor,
} from "@gateweave/track-protocol";
import { and, asc, count, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { recordActivity } from "./activity";
import * as schema from "./db/schema";
import { notify } from "./inbox";
import { ChangeSet, type WriteResult } from "./log";
import { MutationRejected } from "./rejected";
import { movesReminders } from "./reminders";
import { type Db, isOutboundExcluded, toPullRequest, toReplicaIssue } from "./state";
import { teamStatuses } from "./statuses";
import { isSealedSecret, sealedKeyId, type WebhookSealer } from "./webhook-secrets";
import { queueDeliveries } from "./webhooks";

/**
 * GitHub connections: webhooks on GitHub that report a workspace's pull requests and pushes. A
 * delivery's signature is checked against the connection's secret before its body is read. Pull
 * requests then link themselves to the issues they mention and move them on as they progress,
 * and commits on the default branch close the issues they say they fix. Every change is made as
 * GitHub, in one transaction per delivery, and a redelivery applies once.
 */

/** The connection's deliveries are recorded as mutations of this client, for idempotency. */
const GITHUB_CLIENT_ID = "github";

export const GITHUB_WEBHOOK_ACTOR: WebhookActor = {
	id: GITHUB_ACTOR_ID,
	name: "GitHub",
	type: "system",
};

/** A delivery as the gateway passes it on: the raw body, which the signature covers. */
export const githubDelivery = z.object({
	connectionId: z.string().min(1).max(64),
	/** `X-GitHub-Delivery`, unique per delivery and kept on redelivery. */
	deliveryId: z.string().min(1).max(64),
	/** `X-GitHub-Event`. */
	event: z.string().min(1).max(64),
	/** `X-Hub-Signature-256`. */
	signature: z.string().max(128).nullable(),
	body: z.string(),
});
export type GitHubDelivery = z.infer<typeof githubDelivery>;

/** An installation of the GitHub App, as the gateway hands it over once GitHub vouched for it. */
export const githubInstallation = z.object({
	id: z.string().regex(/^\d{1,20}$/),
	account: z.string().min(1).max(100).nullable(),
});

// Settings, for admins. A secret is shown when it is made and never again.

export function listGitHubConnections(db: Db): GitHubConnection[] {
	return db
		.select()
		.from(schema.githubConnections)
		.orderBy(asc(schema.githubConnections.createdAt), asc(schema.githubConnections.id))
		.all()
		.map(toConnection);
}

export function createGitHubConnection(
	db: Db,
	memberId: string,
	now: number,
	secret: string,
	storedSecret: string,
): { connection: GitHubConnection; secret: string } {
	const row = newConnection(db, memberId, now, { secret: storedSecret });
	return { connection: toConnection(row), secret };
}

/**
 * Connects an installation of the deployment's GitHub App, which the gateway has checked the
 * member can reach on GitHub. Its deliveries are signed with the app's secret. Connecting one
 * already connected keeps it, with its account's current name.
 */
export function connectGitHubApp(
	db: Db,
	installation: { id: string; account: string | null },
	memberId: string,
	now: number,
): GitHubConnection {
	const existing = db
		.update(schema.githubConnections)
		.set({ installationAccount: installation.account })
		.where(eq(schema.githubConnections.installationId, installation.id))
		.returning()
		.get();
	if (existing) return toConnection(existing);
	return toConnection(
		newConnection(db, memberId, now, {
			secret: "",
			installationId: installation.id,
			installationAccount: installation.account,
		}),
	);
}

function newConnection(
	db: Db,
	memberId: string,
	now: number,
	fields: Pick<schema.GitHubConnectionRow, "secret"> &
		Partial<Pick<schema.GitHubConnectionRow, "installationId" | "installationAccount">>,
): schema.GitHubConnectionRow {
	const existing = db.select({ n: count() }).from(schema.githubConnections).get();
	if ((existing?.n ?? 0) >= MAX_GITHUB_CONNECTIONS) {
		throw new MutationRejected(
			"invalid",
			`A workspace can have at most ${MAX_GITHUB_CONNECTIONS} GitHub connections`,
		);
	}
	const row: schema.GitHubConnectionRow = {
		id: crypto.randomUUID(),
		createdBy: memberId,
		createdAt: now,
		lastDeliveryAt: null,
		lastEvent: null,
		lastRepository: null,
		installationId: null,
		installationAccount: null,
		...fields,
	};
	db.insert(schema.githubConnections).values(row).run();
	return row;
}

export function rotateGitHubSecret(db: Db, id: string, storedSecret: string): void {
	const row = db
		.update(schema.githubConnections)
		.set({ secret: storedSecret })
		.where(
			and(eq(schema.githubConnections.id, id), isNull(schema.githubConnections.installationId)),
		)
		.returning({ id: schema.githubConnections.id })
		.get();
	if (!row) throw new MutationRejected("not_found", "GitHub connection not found");
}

export function deleteGitHubConnection(db: Db, id: string): void {
	const row = db
		.delete(schema.githubConnections)
		.where(eq(schema.githubConnections.id, id))
		.returning({ id: schema.githubConnections.id })
		.get();
	if (!row) throw new MutationRejected("not_found", "GitHub connection not found");
}

/**
 * Seals plaintext connection secrets and reseals ones under the previous key when the object
 * wakes. Rows no key opens are left alone, as webhook secrets are: their deliveries fail closed.
 * An installation's empty secret is never sealed — its deliveries are signed with the app's.
 */
export async function maintainGitHubSecrets(
	db: Db,
	sealer: WebhookSealer | null,
	transact: <T>(fn: () => T) => T = (fn) => fn(),
): Promise<void> {
	if (!sealer) return;
	const rows = db
		.select({ id: schema.githubConnections.id, secret: schema.githubConnections.secret })
		.from(schema.githubConnections)
		.all();
	const sealed: { id: string; secret: string }[] = [];
	for (const row of rows) {
		if (row.secret === "") continue;
		try {
			const plaintext = isSealedSecret(row.secret) ? await sealer.open(row.secret) : row.secret;
			if (isSealedSecret(row.secret) && sealedKeyId(row.secret) === sealer.currentId) continue;
			sealed.push({ id: row.id, secret: await sealer.seal(plaintext) });
		} catch {
			// Delivery fails closed on its own; a bad row must not keep the workspace asleep.
		}
	}
	transact(() => {
		for (const row of sealed) {
			db.update(schema.githubConnections)
				.set({ secret: row.secret })
				.where(eq(schema.githubConnections.id, row.id))
				.run();
		}
	});
}

// Deliveries

/**
 * Whether the delivery is signed with its connection's secret: GitHub's `X-Hub-Signature-256`,
 * an HMAC-SHA256 of the body. An app installation's deliveries are signed with the app's secret,
 * `appSecret`, which every installation shares, so one also has to be about its own installation.
 * Null when there is no such connection.
 */
export async function verifyGitHubDelivery(
	db: Db,
	delivery: GitHubDelivery,
	appSecret: string | null = null,
	sealer: WebhookSealer | null = null,
): Promise<boolean | null> {
	const connection = db
		.select({
			secret: schema.githubConnections.secret,
			installationId: schema.githubConnections.installationId,
		})
		.from(schema.githubConnections)
		.where(eq(schema.githubConnections.id, delivery.connectionId))
		.get();
	if (!connection) return null;
	let secret: string | null;
	if (connection.installationId !== null) {
		secret = appSecret;
	} else if (isSealedSecret(connection.secret)) {
		// The envelope is recognized before any credential path: where no usable sealer exists —
		// the deployment never configured one, or the configured key is invalid — the delivery is
		// refused rather than the ciphertext passing for a plaintext secret. Likewise one no key
		// opens. Neither path exposes what is stored; the plaintext path below stays only for rows
		// written before sealing or on deployments that never configure it.
		if (!sealer) return false;
		try {
			secret = await sealer.open(connection.secret);
		} catch {
			return false;
		}
	} else {
		secret = connection.secret;
	}
	if (!secret) return false;
	const hex = /^sha256=([0-9a-f]{64})$/i.exec(delivery.signature ?? "")?.[1];
	if (!hex) return false;
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	// `verify` compares in constant time.
	const signed = await crypto.subtle.verify(
		"HMAC",
		key,
		fromHex(hex),
		encoder.encode(delivery.body),
	);
	if (!signed || connection.installationId === null) return signed;
	const about = installationOf.safeParse(parseJson(delivery.body));
	return about.success && String(about.data.installation.id) === connection.installationId;
}

/** The installation an app's delivery is about. */
const installationOf = z.object({ installation: z.object({ id: z.number().int() }) });

/** Acts on a delivery whose signature checked out. Runs in one transaction. */
export function applyGitHubDelivery(db: Db, delivery: GitHubDelivery, now: number): WriteResult {
	const mutationId = `github:${delivery.deliveryId}`;
	const applied = db
		.select()
		.from(schema.appliedMutations)
		.where(eq(schema.appliedMutations.id, mutationId))
		.get();
	if (applied) return { version: applied.version, ops: [] };

	// A body that is not what GitHub sends for the event is skipped, not refused: GitHub would
	// only deliver it again.
	const body = parseJson(delivery.body);
	const from = origin.safeParse(body);
	db.update(schema.githubConnections)
		.set({
			lastDeliveryAt: now,
			lastEvent: delivery.event,
			lastRepository: from.success
				? (from.data.repository?.full_name ?? from.data.organization?.login ?? null)
				: null,
		})
		.where(eq(schema.githubConnections.id, delivery.connectionId))
		.run();

	// The app was uninstalled: its installation, and so its connection, are gone.
	if (delivery.event === "installation" && uninstalled.safeParse(body).success) {
		db.delete(schema.githubConnections)
			.where(eq(schema.githubConnections.id, delivery.connectionId))
			.run();
	}

	const changes = new ChangeSet(db, GITHUB_ACTOR_ID, now);
	const github = new GitHubEvents(db, changes);
	if (delivery.event === "pull_request") {
		const payload = pullRequestPayload.safeParse(body);
		if (payload.success) github.pullRequest(payload.data);
	} else if (delivery.event === "push") {
		const payload = pushPayload.safeParse(body);
		if (payload.success) github.push(payload.data);
	}

	const wake = notify(db, changes, GITHUB_ACTOR_ID, false) || movesReminders(changes.events);
	const result = changes.result();
	db.insert(schema.appliedMutations)
		.values({ id: mutationId, clientId: GITHUB_CLIENT_ID, version: result.version, at: now })
		.run();
	const queued = queueDeliveries(db, GITHUB_WEBHOOK_ACTOR, changes.events, result.version, now);
	return { ...result, queued, wake };
}

// The parts of GitHub's payloads that matter here.

const uninstalled = z.object({ action: z.literal("deleted") });

/** Where any delivery came from: a repository, or for an organization's ping, the organization. */
const origin = z.object({
	repository: z.object({ full_name: z.string().max(200) }).optional(),
	organization: z.object({ login: z.string().max(100) }).optional(),
});

const pullRequestPayload = z.object({
	action: z.string(),
	repository: z.object({ full_name: z.string() }),
	pull_request: z.object({
		id: z.number(),
		number: z.number().int(),
		title: z.string(),
		body: z.string().nullable(),
		html_url: z.string(),
		state: z.enum(["open", "closed"]),
		draft: z.boolean().optional(),
		merged_at: z.string().nullable().optional(),
		head: z.object({ ref: z.string(), sha: z.string().optional() }),
		user: z.object({ login: z.string() }).nullable(),
		/** The author's relation to the repository, as GitHub reports it on every pull request. */
		author_association: z.string().max(40).optional(),
		created_at: z.string(),
	}),
});
type PullRequestPayload = z.infer<typeof pullRequestPayload>;

const pushPayload = z.object({
	ref: z.string(),
	repository: z.object({ full_name: z.string(), default_branch: z.string() }),
	commits: z.array(
		z.object({
			id: z.string(),
			message: z.string(),
			url: z.string(),
			/** False for a commit an earlier push to another branch already brought. */
			distinct: z.boolean().optional(),
		}),
	),
});
type PushPayload = z.infer<typeof pushPayload>;

/**
 * Authors whose open pull requests move the issues they name (TRK-219). On a public repository
 * anybody can open one, from a fork, with a title that names our issues; their pull request only
 * links. GitHub reports bots such as Dependabot as CONTRIBUTOR or NONE, so theirs only link too. A
 * merge needs write access, so a merged pull request closes what it closes whoever opened it.
 */
const MOVING_AUTHORS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** Actions that change what a pull request's state means for its issues. */
const STATE_ACTIONS = new Set(["opened", "reopened", "ready_for_review", "converted_to_draft"]);

/**
 * Where GitHub takes issues: to the status of this key when the team has it in the expected
 * category, as every team does until it changes its statuses, and otherwise to the first status
 * of that category in the team's order.
 */
const TARGETS = {
	in_progress: "started",
	in_review: "started",
	done: "completed",
} as const;
type Target = keyof typeof TARGETS;

/** Keys a pull request can link, at most: past this, a long body is not worth reading. */
const MAX_REFERENCES = 50;

/** A key as it may appear in text: a team key and a number, in any case. */
const KEY = /\b([a-z][a-z0-9]{0,6})-(\d{1,9})\b/gi;
/** A closing word, then a key: "Fixes TRK-12", "closes: trk-12". */
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+([a-z][a-z0-9]{0,6}-\d{1,9})\b/gi;
/** "Part of TRK-12": one slice of a larger issue, which merging must leave open. */
const PART_OF = /\bpart\s+of:?\s+([a-z][a-z0-9]{0,6}-\d{1,9})\b/gi;

interface Reference {
	issue: schema.IssueRow;
	closing: boolean;
	/** Named where a pull request says what it is about, not only somewhere in its description. */
	about: boolean;
}

function asAbout(mention: Mention): Mention {
	return { ...mention, about: true };
}

class GitHubEvents {
	/** The workspace's teams by key, loaded when first needed. */
	#teams: Map<string, string> | undefined;

	constructor(
		private readonly db: Db,
		private readonly changes: ChangeSet,
	) {}

	pullRequest({ action, repository, pull_request: pr }: PullRequestPayload): void {
		const id = `github:${pr.id}`;
		const existing = this.db
			.select()
			.from(schema.pullRequests)
			.where(eq(schema.pullRequests.id, id))
			.get();
		// The branch was named for the issue, so merging it closes the issue. A description can name an
		// issue for any reason, even to say it is left out, so there a key only links it. It comes last,
		// since the first mention of a key says whether the pull request is about it. "Part of" says
		// the pull request is about an issue it does not finish: work on one issue often spans several
		// pull requests from branches named for it, and the first to merge must not close it. It wins
		// over a branch name and a closing word, since an issue closed too early hides the work left.
		const slices = partOf(`${pr.title}\n${pr.body ?? ""}`);
		const references = this.#resolve(
			[
				...mentions(pr.head.ref, true).map(asAbout),
				...mentions(pr.title).map(asAbout),
				...mentions(pr.body ?? ""),
			].map((mention) =>
				slices.has(`${mention.teamKey}-${mention.number}`)
					? { ...mention, closing: false, about: true }
					: mention,
			),
		);
		if (!existing && references.size === 0) return;

		const state = pullRequestState(pr);
		// A merged pull request never opens again, so this delivery left GitHub before the merge and
		// came after it: what it says is old, and it changes nothing (WEB-363).
		if (existing?.state === "merged" && state !== "merged") return;
		const row: schema.PullRequestRow = {
			id,
			repository: repository.full_name,
			number: pr.number,
			// GitHub's text is stored as it is shown, so it is cleaned as typed text is (TRK-79).
			title: cleanText(pr.title),
			url: pr.html_url,
			state,
			branch: cleanText(pr.head.ref),
			// A new commit reports itself with its own SHA; a delivery that carries none keeps
			// what an earlier one stored rather than forgetting it.
			revision: pr.head.sha ?? existing?.revision ?? null,
			author: pr.user ? cleanText(pr.user.login) : null,
			issueIds: [...references.keys()],
			closingIssueIds: [...references].filter(([, ref]) => ref.closing).map(([key]) => key),
			createdAt: existing?.createdAt ?? (Date.parse(pr.created_at) || this.changes.now),
			updatedAt: this.changes.now,
		};
		if (!existing || !samePullRequest(existing, row)) {
			this.db
				.insert(schema.pullRequests)
				.values(row)
				.onConflictDoUpdate({ target: schema.pullRequests.id, set: row })
				.run();
			this.changes.put("pullRequest", toPullRequest(row));
		}

		const source: ActivitySource = {
			type: "pull_request",
			label: `${repository.full_name}#${pr.number}`,
			url: pr.html_url,
		};
		const linked = new Set(existing?.issueIds);
		const closed = new Set(existing?.closingIssueIds);
		const moved = STATE_ACTIONS.has(action) || (action === "closed" && state === "merged");
		// A delivery without the field is treated as a stranger's: it links and moves nothing.
		const ours = MOVING_AUTHORS.has(pr.author_association ?? "");
		if (!ours && state !== "merged") return;
		for (const [issueId, reference] of references) {
			if (!reference.about && !reference.closing) continue;
			// An edit or a new commit says nothing new about issues that were already linked, and
			// someone may have moved them on purpose since. A closing word added by an edit is news.
			const newlyClosing = reference.closing && !closed.has(issueId);
			if (!moved && linked.has(issueId) && !newlyClosing) continue;
			const target = targetStatus(state, reference.closing);
			if (target) this.#advance(issueId, target, source);
		}
	}

	push({ ref, repository, commits }: PushPayload): void {
		if (ref !== `refs/heads/${repository.default_branch}`) return;
		for (const commit of commits) {
			if (commit.distinct === false) continue;
			// A squash or merge commit carries its pull request's title, and often its description, so
			// "Part of" keeps an issue open here as it does on the pull request.
			const slices = partOf(commit.message);
			const closing = mentions(commit.message).filter(
				(mention) => mention.closing && !slices.has(`${mention.teamKey}-${mention.number}`),
			);
			const source: ActivitySource = {
				type: "commit",
				label: `${repository.full_name}@${commit.id.slice(0, 7)}`,
				url: commit.url,
			};
			for (const issueId of this.#resolve(closing).keys()) this.#advance(issueId, "done", source);
		}
	}

	/**
	 * Moves an issue to a status further along its team's order, as GitHub. An issue in a closed
	 * status stays where it is, and so does a request in intake.
	 */
	#advance(issueId: string, to: Target, source: ActivitySource): void {
		// Read again: an earlier commit of the same push may have moved it.
		const issue = this.db
			.select()
			.from(schema.issues)
			.where(and(eq(schema.issues.id, issueId), isNull(schema.issues.deletedAt)))
			.get();
		// A request waits for a person to accept or decline it; a pull request decides neither.
		if (!issue || issue.intake) return;
		const statuses = teamStatuses(this.db, issue.teamId);
		const current = statuses.find((status) => status.key === issue.status);
		if (current && isClosedCategory(current.category)) return;
		const order = liveStatuses(statuses);
		const category = TARGETS[to];
		const target =
			order.find((status) => status.key === to && status.category === category) ??
			order.find((status) => status.category === category);
		if (!target) return;
		const at = order.findIndex((status) => status.key === issue.status);
		if (at >= order.indexOf(target)) return;

		const version = this.changes.nextVersion;
		// The stamp makes a stale offline edit to the status conflict rather than undo this.
		const fieldStamps = { ...issue.fieldStamps, status: { version, clientId: GITHUB_CLIENT_ID } };
		const row = this.db
			.update(schema.issues)
			.set({ status: target.key, fieldStamps, version, updatedAt: this.changes.now })
			.where(eq(schema.issues.id, issue.id))
			.returning()
			.get();
		if (!row) return;
		this.changes.put("issue", toReplicaIssue(row, isOutboundExcluded(this.db, row.id)));
		this.changes.events.push({ type: "issue.updated", issue: row, previous: issue });
		const change = { type: "status", from: issue.status, to: target.key } as const;
		recordActivity(this.db, this.changes, issue, GITHUB_ACTOR_ID, change, null, source);
	}

	/** The live issues that mentions name, by id. A closing mention of an issue wins. */
	#resolve(mentioned: Mention[]): Map<string, Reference> {
		this.#teams ??= new Map(
			this.db
				.select({ id: schema.teams.id, key: schema.teams.key })
				.from(schema.teams)
				.all()
				.map((team) => [team.key, team.id]),
		);
		// By key; null for a key that names no live issue.
		const byKey = new Map<string, Reference | null>();
		for (const { teamKey, number, closing, about = false } of mentioned) {
			const key = `${teamKey}-${number}`;
			const known = byKey.get(key);
			if (known !== undefined) {
				if (known) known.closing ||= closing;
				continue;
			}
			if (byKey.size >= MAX_REFERENCES) break;
			const teamId = this.#teams.get(teamKey);
			const issue =
				teamId === undefined
					? undefined
					: this.db
							.select()
							.from(schema.issues)
							.where(
								and(
									eq(schema.issues.teamId, teamId),
									eq(schema.issues.number, number),
									isNull(schema.issues.deletedAt),
								),
							)
							.get();
			byKey.set(key, issue ? { issue, closing, about } : null);
		}
		const found = new Map<string, Reference>();
		for (const reference of byKey.values()) {
			if (reference) found.set(reference.issue.id, reference);
		}
		return found;
	}
}

interface Mention {
	teamKey: string;
	number: number;
	closing: boolean;
	about?: boolean;
}

/**
 * The issue keys in a piece of text, uppercased. Each is closing when `closing` says so (as for a
 * branch name) or when a closing word comes right before it.
 */
export function mentions(text: string, closing = false): Mention[] {
	const closed = new Set<string>();
	for (const match of text.matchAll(CLOSING)) {
		for (const mention of mentions(match[1] ?? ""))
			closed.add(`${mention.teamKey}-${mention.number}`);
	}
	const found: Mention[] = [];
	for (const match of text.matchAll(KEY)) {
		const teamKey = (match[1] ?? "").toUpperCase();
		const number = Number(match[2]);
		found.push({ teamKey, number, closing: closing || closed.has(`${teamKey}-${number}`) });
	}
	return found;
}

/** The keys a text says it is part of, uppercased: "Part of TRK-12", "part of: trk-12". */
export function partOf(text: string): Set<string> {
	const keys = new Set<string>();
	for (const match of text.matchAll(PART_OF)) {
		for (const mention of mentions(match[1] ?? ""))
			keys.add(`${mention.teamKey}-${mention.number}`);
	}
	return keys;
}

function pullRequestState(pr: PullRequestPayload["pull_request"]): PullRequestState {
	if (pr.merged_at) return "merged";
	if (pr.state === "closed") return "closed";
	return pr.draft ? "draft" : "open";
}

/** Where a pull request in this state takes the issues it links. */
function targetStatus(state: PullRequestState, closing: boolean): Target | null {
	switch (state) {
		case "draft":
			return "in_progress";
		case "open":
			return "in_review";
		case "merged":
			return closing ? "done" : null;
		case "closed":
			return null;
	}
}

function samePullRequest(a: schema.PullRequestRow, b: schema.PullRequestRow): boolean {
	return (
		a.title === b.title &&
		a.state === b.state &&
		a.branch === b.branch &&
		a.revision === b.revision &&
		a.repository === b.repository &&
		a.url === b.url &&
		a.author === b.author &&
		a.issueIds.join() === b.issueIds.join() &&
		a.closingIssueIds.join() === b.closingIssueIds.join()
	);
}

function toConnection({
	secret: _,
	installationId,
	installationAccount,
	...row
}: schema.GitHubConnectionRow): GitHubConnection {
	return {
		...row,
		installation:
			installationId === null ? null : { id: installationId, account: installationAccount },
	};
}

export function newSecret(): string {
	return [...crypto.getRandomValues(new Uint8Array(32))]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i += 1)
		bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return bytes;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
