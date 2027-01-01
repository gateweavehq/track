import {
	type Issue,
	MAX_WEBHOOKS_PER_WORKSPACE,
	SYSTEM_ACTOR_ID,
	statusId,
	WEBHOOK_TEST_EVENT,
	type Webhook,
	type WebhookActor,
	type WebhookDelivery,
	type WebhookInput,
	type WebhookIssue,
	type WebhookPatch,
	type WebhookPayload,
	webhookInput,
	webhookPatch,
} from "@gateweave/track-protocol";
import { formatIssues, maxChars, minChars } from "@gateweave/track-protocol/valibot";
import { and, asc, count, desc, eq, inArray, isNotNull, lt, lte, min, ne, sql } from "drizzle-orm";
import * as v from "valibot";
import { z } from "zod";
import * as schema from "./db/schema";
import { MutationRejected } from "./rejected";
import { type Db, toComment, toIssue, toProject, toProjectUpdate, toProposal } from "./state";
import {
	fromBase64,
	isSealedSecret,
	sealedKeyId,
	toBase64,
	type WebhookSealer,
} from "./webhook-secrets";

/**
 * Webhooks, delivered by the workspace's own Durable Object. A change queues its deliveries in
 * the transaction that makes it (an outbox), so a delivery is never lost and never sent for a
 * change that rolled back. The alarm sends them, outside any transaction, and retries failures.
 */

/** Where the workspace lives, for payloads and links. The gateway records it with each change. */
export interface WorkspaceLink {
	id: string;
	slug: string;
	/** The app's origin, such as `https://track.example.com`. */
	origin: string;
}

/**
 * An http or https URL as Zod's `url({ protocol: /^https?$/ })` read one: trimmed, with `://`
 * after the scheme, parsed by the runtime, and given back with tabs and line breaks taken out.
 */
const httpUrl = v.pipe(
	v.string(),
	v.rawTransform(({ dataset, addIssue, NEVER }) => {
		const trimmed = dataset.value.trim();
		const url = /^https?:\/\//i.test(trimmed) ? URL.parse(trimmed) : null;
		if (!url || !/^https?:$/.test(url.protocol)) {
			addIssue({ message: "Invalid URL" });
			return NEVER;
		}
		return trimmed.replace(/[\t\n\r]/g, "");
	}),
);

const linkPart = v.pipe(v.string(), minChars(1), maxChars(64));
export const workspaceLink = v.object({ id: linkPart, slug: linkPart, origin: httpUrl });

/** What a mutation did, in the terms webhooks report. Handlers add these to their change set. */
export type ChangeEvent =
	| { type: "issue.created" | "issue.deleted"; issue: schema.IssueRow }
	// `quiet` when the change is to the workspace rather than the issue, such as moving the issues
	// of a removed status: webhooks report it, inboxes do not.
	| { type: "issue.updated"; issue: schema.IssueRow; previous: schema.IssueRow; quiet?: boolean }
	| { type: "comment.created" | "comment.deleted"; comment: schema.CommentRow }
	| { type: "comment.updated"; comment: schema.CommentRow; previous: schema.CommentRow }
	| { type: "proposal.created" | "proposal.updated"; proposal: schema.ProposalRow }
	// The row as decided: it carries who decided it and when.
	| { type: "proposal.accepted" | "proposal.dismissed"; proposal: schema.ProposalRow }
	// The row as it was. Also removed, one by one, when either of its issues is deleted.
	| { type: "relation.created" | "relation.deleted"; relation: schema.RelationRow }
	// The update as it is now, or as it was when deleted, and its project as it is.
	| {
			type: "project_update.created" | "project_update.updated" | "project_update.deleted";
			update: schema.ProjectUpdateRow;
			project: schema.ProjectRow;
	  };

/** How long a receiver has to answer. */
export const DELIVERY_TIMEOUT_MS = 10_000;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The waits before each retry, so a delivery gets one attempt more than there are delays. */
export const RETRY_DELAYS_MS = [5_000, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 5 * HOUR, 10 * HOUR];

/** Finished deliveries are kept this long, without their bodies, for settings to show. */
export const DELIVERY_RETENTION_MS = 7 * 24 * HOUR;

/**
 * What a finished delivery holds for a body. Nothing sends or shows it again, and a comment's
 * holds the comment and its whole issue, so a week of them outgrew the comments themselves.
 */
const NO_BODY = "";

/**
 * Requests one workspace's webhooks make in an hour, tests and retries among them. A large import
 * or a bulk change stays under it; past it, deliveries wait for the next hour and none is dropped.
 */
export const MAX_WEBHOOK_SENDS_PER_HOUR = 2000;
const SENDS_KEY = "webhook_sends";
const WAITING_ITS_TURN =
	"Waiting: this workspace has sent many webhooks. It goes out within an hour";

/** The hour being counted and what has been sent in it. */
export interface SendCount {
	since: number;
	sent: number;
}

/** Where the count is kept, as the Durable Object's key-value storage keeps it. */
export interface SendCounter {
	get<T>(key: string): T | undefined;
	put<T>(key: string, value: T): void;
}

const RECENT_DELIVERIES = 10;
const BATCH_SIZE = 50;
const CONCURRENCY = 10;
/** A claimed delivery is due again after this, in case the object restarts while sending it. */
const CLAIM_MS = DELIVERY_TIMEOUT_MS + MINUTE;
const LINK_KEY = "workspace_link";
/** Durable Object SQLite binds at most 100 parameters per statement. */
const LABEL_LOOKUP_CHUNK = 90;
const ID_CHUNK = 90;
const SECRET_PREFIX = "whsec_";

// Recording, inside the mutation's transaction.

/** Records where the workspace lives. Cheap when nothing changed, so gateways call it freely. */
export function saveLink(db: Db, link: WorkspaceLink): void {
	const value = JSON.stringify(v.parse(workspaceLink, link));
	db.insert(schema.meta)
		.values({ key: LINK_KEY, value })
		.onConflictDoUpdate({ target: schema.meta.key, set: { value } })
		.run();
}

/** Follows a change of the workspace's slug, if webhooks ever recorded a link. */
export function renameLink(db: Db, slug: string): void {
	const link = readLink(db);
	if (link) saveLink(db, { ...link, slug });
}

export function readLink(db: Db): WorkspaceLink | undefined {
	const row = db.select().from(schema.meta).where(eq(schema.meta.key, LINK_KEY)).get();
	return row ? v.parse(workspaceLink, JSON.parse(row.value)) : undefined;
}

function activeWebhooks(db: Db) {
	return db.select().from(schema.webhooks).where(eq(schema.webhooks.active, true)).all();
}

function hearsEvent(
	webhook: typeof schema.webhooks.$inferSelect,
	eventType: ChangeEvent["type"],
	teamIds: readonly string[],
	actor: schema.MemberRow | WebhookActor | null,
): boolean {
	return (
		webhook.events.includes(eventType) &&
		(webhook.teamId === null || teamIds.includes(webhook.teamId)) &&
		// An agent's own changes would set it off again.
		!(actor && "userId" in actor && webhook.agentId === actor.userId)
	);
}

/** Checks a direct update before its history is written, without building a delivery. */
export function queuesIssueUpdate(
	db: Db,
	actor: schema.MemberRow,
	event: Extract<ChangeEvent, { type: "issue.updated" }>,
): boolean {
	const teamIds = [event.issue.teamId];
	return (
		activeWebhooks(db).some((webhook) => hearsEvent(webhook, event.type, teamIds, actor)) &&
		readLink(db) !== undefined &&
		issueUpdatedFrom(event) !== undefined
	);
}

/**
 * Queues a delivery of each event to each active webhook that wants it. Returns how many. The
 * actor is the member who made the change, or who made it on the server's side: Track itself when
 * null, or an integration such as GitHub.
 */
export function queueDeliveries(
	db: Db,
	actor: schema.MemberRow | WebhookActor | null,
	events: readonly ChangeEvent[],
	version: number,
	now: number,
): number {
	if (events.length === 0) return 0;
	const webhooks = activeWebhooks(db);
	// Webhooks are made through a gateway, which records the link first.
	const link = readLink(db);
	if (webhooks.length === 0 || !link) return 0;

	const payloads = new Payloads(db, link, actor, version, now);
	let queued = 0;
	for (const event of events) {
		const built = payloads.build(event);
		if (!built) continue;
		for (const webhook of webhooks) {
			if (!hearsEvent(webhook, event.type, built.teamIds, actor)) continue;
			insertDelivery(db, webhook.id, event.type, built.body, now);
			queued += 1;
		}
	}
	return queued;
}

function insertDelivery(
	db: Db,
	webhookId: string,
	event: WebhookDelivery["event"],
	body: string,
	now: number,
): void {
	db.insert(schema.webhookDeliveries)
		.values({
			id: `msg_${crypto.randomUUID().replaceAll("-", "")}`,
			webhookId,
			event,
			payload: body,
			status: "pending",
			attempts: 0,
			nextAttemptAt: now,
			createdAt: now,
			updatedAt: now,
		})
		.run();
}

/** Builds each event's body once, however many webhooks get it. */
class Payloads {
	readonly #teamKeys = new Map<string, string>();
	readonly #actor: WebhookActor;
	readonly #timestamp: string;

	constructor(
		private readonly db: Db,
		private readonly link: WorkspaceLink,
		actor: schema.MemberRow | WebhookActor | null,
		private readonly version: number,
		now: number,
	) {
		if (actor === null) this.#actor = { id: SYSTEM_ACTOR_ID, name: "Track", type: "system" };
		else if ("userId" in actor) {
			const type = actor.role === "agent" ? "agent" : "person";
			this.#actor = { id: actor.userId, name: actor.name, type };
		} else this.#actor = actor;
		this.#timestamp = new Date(now).toISOString();
	}

	/** `teamIds` are the teams whose webhooks hear it: a relation can join two teams' issues. */
	build(event: ChangeEvent): { teamIds: string[]; body: string } | undefined {
		if ("update" in event) return this.#projectUpdate(event);
		let issueRow: schema.IssueRow | undefined;
		if ("issue" in event) issueRow = event.issue;
		else if ("comment" in event) issueRow = this.#issue(event.comment.issueId);
		else if ("proposal" in event) issueRow = this.#issue(event.proposal.issueId);
		else issueRow = this.#issue(event.relation.issueId);
		if (!issueRow || this.#outboundExcluded(issueRow.id)) return undefined;
		const issue = this.#webhookIssue(issueRow);
		const change = {
			workspace: { id: this.link.id, slug: this.link.slug },
			version: this.version,
			actor: this.#actor,
			issue,
		};

		let payload: WebhookPayload;
		let teamIds = [issueRow.teamId];
		if ("relation" in event) {
			// A deleted issue keeps its row, so a relation removed along with it still resolves.
			const related = this.#issue(event.relation.relatedIssueId);
			if (!related || this.#outboundExcluded(related.id)) return undefined;
			teamIds = [...new Set([issueRow.teamId, related.teamId])];
			payload = {
				type: event.type,
				timestamp: this.#timestamp,
				data: { ...change, relatedIssue: this.#webhookIssue(related), relation: event.relation },
			};
		} else if (event.type === "issue.updated") {
			const from = issueUpdatedFrom(event);
			if (!from) return undefined;
			payload = {
				type: event.type,
				timestamp: this.#timestamp,
				data: { ...change, updatedFrom: from },
			};
		} else if ("proposal" in event) {
			const proposal = { ...toProposal(event.proposal), issueKey: issue.key };
			if (event.type === "proposal.created" || event.type === "proposal.updated") {
				payload = { type: event.type, timestamp: this.#timestamp, data: { ...change, proposal } };
			} else {
				// A person decides on their own mutation, and an agent withdraws with its own.
				payload = {
					type: event.type,
					timestamp: this.#timestamp,
					data: {
						...change,
						proposal,
						decidedBy: this.#actor,
						decidedAt: event.proposal.decidedAt ?? 0,
					},
				};
			}
		} else if ("comment" in event) {
			payload = {
				type: event.type,
				timestamp: this.#timestamp,
				data: {
					...change,
					comment: {
						// How it was written is for replicas; a webhook says what it always said.
						...toComment({ ...event.comment, via: null }),
						// Left out when unset, so receivers of ordinary comments see no difference.
						...(event.comment.routing && { routing: event.comment.routing }),
					},
				},
			};
		} else {
			payload = { type: event.type, timestamp: this.#timestamp, data: change };
		}
		return { teamIds, body: JSON.stringify(payload) };
	}

	/** A project belongs to no team, so no team's webhook hears of it: `teamIds` is empty. */
	#projectUpdate(event: Extract<ChangeEvent, { update: unknown }>) {
		const url = new URL(
			`/${encodeURIComponent(this.link.slug)}/project/${encodeURIComponent(event.project.id)}`,
			this.link.origin,
		);
		const payload: WebhookPayload = {
			type: event.type,
			timestamp: this.#timestamp,
			data: {
				workspace: { id: this.link.id, slug: this.link.slug },
				version: this.version,
				actor: this.#actor,
				project: { ...toProject(event.project), url: url.href },
				update: toProjectUpdate(event.update),
			},
		};
		return { teamIds: [], body: JSON.stringify(payload) };
	}

	#issue(id: string) {
		return this.db.select().from(schema.issues).where(eq(schema.issues.id, id)).get();
	}

	#outboundExcluded(issueId: string): boolean {
		return (
			this.db
				.select({ issueId: schema.outboundExcludedIssues.issueId })
				.from(schema.outboundExcludedIssues)
				.where(eq(schema.outboundExcludedIssues.issueId, issueId))
				.get() !== undefined
		);
	}

	#webhookIssue(row: schema.IssueRow): WebhookIssue {
		let teamKey = this.#teamKeys.get(row.teamId);
		if (teamKey === undefined) {
			const team = this.db
				.select({ key: schema.teams.key })
				.from(schema.teams)
				.where(eq(schema.teams.id, row.teamId))
				.get();
			teamKey = team?.key ?? "";
			this.#teamKeys.set(row.teamId, teamKey);
		}
		const key = `${teamKey}-${row.number}`;
		const url = new URL(`/${encodeURIComponent(this.link.slug)}/issue/${key}`, this.link.origin);
		const status = this.db
			.select({ name: schema.statuses.name, category: schema.statuses.category })
			.from(schema.statuses)
			.where(eq(schema.statuses.id, statusId(row.teamId, row.status)))
			.get();
		const signal = this.db
			.select({
				source: {
					id: schema.sources.id,
					name: schema.sources.name,
					product: schema.sources.product,
				},
				key: schema.signals.key,
				type: schema.signals.type,
				subject: schema.signals.subject,
				severity: schema.signals.severity,
				state: schema.signals.state,
			})
			.from(schema.signals)
			.innerJoin(schema.sources, eq(schema.sources.id, schema.signals.sourceId))
			.where(eq(schema.signals.issueId, row.id))
			.get();
		return {
			...toIssue(row, false),
			...(signal && { signal }),
			key,
			url: url.href,
			labels: this.#labelsOf(row.labelIds),
			assignee: row.assigneeId === null ? null : this.#memberOf(row.assigneeId),
			statusName: status?.name ?? row.status,
			statusCategory: status?.category ?? "backlog",
		};
	}

	/**
	 * The member by the name they have now, as people rename themselves. A member who left keeps
	 * their row, so an issue still assigned to them names them too.
	 */
	#memberOf(userId: string): { id: string; name: string } | null {
		const member = this.db
			.select({ name: schema.members.name })
			.from(schema.members)
			.where(eq(schema.members.userId, userId))
			.get();
		return member ? { id: userId, name: member.name } : null;
	}

	/**
	 * Reads the names now, since labels get renamed: nothing is cached past this payload. Ids
	 * are looked up in chunks, as Durable Object SQLite allows only so many bound parameters.
	 */
	#labelsOf(ids: readonly string[]): { id: string; name: string }[] {
		const names = new Map<string, string>();
		for (let start = 0; start < ids.length; start += LABEL_LOOKUP_CHUNK) {
			const rows = this.db
				.select({ id: schema.labels.id, name: schema.labels.name })
				.from(schema.labels)
				.where(inArray(schema.labels.id, ids.slice(start, start + LABEL_LOOKUP_CHUNK)))
				.all();
			for (const row of rows) names.set(row.id, row.name);
		}
		// In the order of labelIds, leaving out any id with no row.
		return ids.flatMap((id) => {
			const name = names.get(id);
			return name === undefined ? [] : [{ id, name }];
		});
	}
}

/** Fields that change with every write, or only reorder the list, are not changes to report. */
const UNREPORTED: ReadonlySet<keyof Issue> = new Set(["version", "updatedAt", "sortOrder"]);

function issueUpdatedFrom(
	event: Extract<ChangeEvent, { type: "issue.updated" }>,
): Partial<Issue> | undefined {
	const previous = toIssue(event.previous, false);
	const issue = toIssue(event.issue, false);
	const from: Record<string, unknown> = {};
	for (const field of Object.keys(issue) as (keyof Issue)[]) {
		if (UNREPORTED.has(field)) continue;
		if (JSON.stringify(previous[field]) !== JSON.stringify(issue[field])) {
			from[field] = previous[field];
		}
	}
	// An update to the manual order alone is not worth telling anyone.
	return Object.keys(from).length ? (from as Partial<Issue>) : undefined;
}

// Management, by admins through a gateway. Each runs inside a transaction.

export interface WebhookList {
	webhooks: Webhook[];
	/** Each webhook's latest deliveries, newest first. */
	deliveries: WebhookDelivery[];
}

export function listWebhooks(db: Db): WebhookList {
	const rows = db.select().from(schema.webhooks).orderBy(asc(schema.webhooks.createdAt)).all();
	const deliveries = rows.flatMap((row) =>
		db
			.select()
			.from(schema.webhookDeliveries)
			.where(eq(schema.webhookDeliveries.webhookId, row.id))
			.orderBy(desc(schema.webhookDeliveries.createdAt))
			.limit(RECENT_DELIVERIES)
			.all()
			.map(toDelivery),
	);
	return { webhooks: rows.map(toWebhook), deliveries };
}

export function createWebhook(
	db: Db,
	link: WorkspaceLink,
	input: WebhookInput,
	now: number,
	secret = newSecret(),
	storedSecret = secret,
): { webhook: Webhook; secret: string } {
	const fields = parse(webhookInput, input);
	checkUrl(fields.url, link);
	const existing = db.select({ n: count() }).from(schema.webhooks).get();
	if ((existing?.n ?? 0) >= MAX_WEBHOOKS_PER_WORKSPACE) {
		throw new MutationRejected(
			"invalid",
			`A workspace can have at most ${MAX_WEBHOOKS_PER_WORKSPACE} webhooks`,
		);
	}
	checkTargets(db, fields);

	const row: schema.WebhookRow = {
		id: crypto.randomUUID(),
		...fields,
		secret: storedSecret,
		secretStart: secret.slice(0, SECRET_PREFIX.length + 4),
		active: true,
		createdAt: now,
		updatedAt: now,
	};
	db.insert(schema.webhooks).values(row).run();
	return { webhook: toWebhook(row), secret };
}

export function updateWebhook(
	db: Db,
	link: WorkspaceLink,
	id: string,
	patch: WebhookPatch,
	now: number,
): Webhook {
	const webhook = findWebhook(db, id);
	const fields = parse(webhookPatch, patch);
	if (fields.url !== undefined) checkUrl(fields.url, link);
	checkTargets(db, fields);

	const row = db
		.update(schema.webhooks)
		.set({ ...fields, updatedAt: now })
		.where(eq(schema.webhooks.id, webhook.id))
		.returning()
		.get();
	if (!row) throw new MutationRejected("not_found", "Webhook not found");
	// What was still on its way goes as the webhook is now: nothing once it is paused, and only
	// what it still listens to. A new URL takes the rest.
	dropUnwanted(db, row, now);
	return toWebhook(row);
}

export function deleteWebhook(db: Db, id: string): void {
	const webhook = findWebhook(db, id);
	db.delete(schema.webhookDeliveries)
		.where(eq(schema.webhookDeliveries.webhookId, webhook.id))
		.run();
	db.delete(schema.webhooks).where(eq(schema.webhooks.id, webhook.id)).run();
}

/** Replaces the secret. Deliveries signed with the old one fail until the receiver has the new. */
export function rotateSecret(
	db: Db,
	id: string,
	now: number,
	secret = newSecret(),
	storedSecret = secret,
): string {
	const webhook = findWebhook(db, id);
	db.update(schema.webhooks)
		.set({
			secret: storedSecret,
			secretStart: secret.slice(0, SECRET_PREFIX.length + 4),
			updatedAt: now,
		})
		.where(eq(schema.webhooks.id, webhook.id))
		.run();
	return secret;
}

/** Queues a `webhook.test` delivery, whatever events the webhook subscribes to. */
export function queueTest(db: Db, id: string, now: number): void {
	const webhook = findWebhook(db, id);
	if (!webhook.active) throw new MutationRejected("invalid", "Resume the webhook first");
	const link = readLink(db);
	if (!link) throw new MutationRejected("invalid", "The workspace has no link yet");
	const payload: WebhookPayload = {
		type: WEBHOOK_TEST_EVENT,
		timestamp: new Date(now).toISOString(),
		data: { workspace: { id: link.id, slug: link.slug }, webhookId: webhook.id },
	};
	insertDelivery(db, webhook.id, WEBHOOK_TEST_EVENT, JSON.stringify(payload), now);
}

/**
 * Where webhooks may point. Plain http only where the app itself runs on it, which is local
 * development. Never at the app's own host: a Worker cannot fetch itself, and it is no receiver
 * anyway.
 */
function checkUrl(url: string, link: WorkspaceLink): void {
	const target = new URL(url);
	const app = new URL(link.origin);
	if (target.protocol !== "https:" && app.protocol === "https:") {
		throw new MutationRejected("invalid", "Use an https URL");
	}
	if (sameHost(target, app)) {
		throw new MutationRejected("invalid", "A webhook cannot point at Track itself");
	}
	if (target.username || target.password) {
		throw new MutationRejected("invalid", "Leave the user name and password out of the URL");
	}
}

/** Whether two URLs name one host and port, as `track.example.com.` and `track.example.com` do. */
function sameHost(one: URL, other: URL): boolean {
	const host = (url: URL) => `${url.hostname.replace(/\.$/, "")}:${url.port}`;
	return host(one) === host(other);
}

function checkTargets(db: Db, fields: { teamId?: string | null; agentId?: string | null }) {
	if (fields.teamId) {
		const team = db
			.select({ id: schema.teams.id })
			.from(schema.teams)
			.where(eq(schema.teams.id, fields.teamId))
			.get();
		if (!team) throw new MutationRejected("not_found", "Team not found");
	}
	if (fields.agentId) {
		const agent = db
			.select({ role: schema.members.role })
			.from(schema.members)
			.where(eq(schema.members.userId, fields.agentId))
			.get();
		if (agent?.role !== "agent") throw new MutationRejected("not_found", "Agent not found");
	}
}

function findWebhook(db: Db, id: string): schema.WebhookRow {
	const webhook = db.select().from(schema.webhooks).where(eq(schema.webhooks.id, id)).get();
	if (!webhook) throw new MutationRejected("not_found", "Webhook not found");
	return webhook;
}

function parse<T extends v.GenericSchema>(schemaOf: T, value: unknown): v.InferOutput<T> {
	const result = v.safeParse(schemaOf, value);
	if (!result.success) throw new MutationRejected("invalid", formatIssues(result.issues));
	return result.output;
}

/** Why a delivery that was waiting no longer goes, as settings show it. */
const PAUSED = "Webhook paused";
const NOT_THAT_EVENT = "The webhook no longer listens to that event";
const NOT_THAT_TEAM = "The webhook no longer hears that team";
const AGENTS_OWN = "The change was the webhook's agent's own";

/** What a waiting delivery is about, read from the payload Track wrote for it. */
interface Waiting {
	event: string;
	/** The teams whose webhooks hear it, as `Payloads.build` gave them: none for a project's. */
	teamIds: string[];
	/** The member who made the change, unless Track or an integration did. */
	memberId: string | null;
}

/** Why the webhook, as it is now, wouldn't have queued the delivery; null when it would. */
function unwanted(webhook: schema.WebhookRow, delivery: Waiting): string | null {
	if (!webhook.active) return PAUSED;
	// A test goes whatever the webhook listens to.
	if (delivery.event === WEBHOOK_TEST_EVENT) return null;
	if (!(webhook.events as readonly string[]).includes(delivery.event)) return NOT_THAT_EVENT;
	if (webhook.teamId !== null && !delivery.teamIds.includes(webhook.teamId)) return NOT_THAT_TEAM;
	if (webhook.agentId !== null && delivery.memberId === webhook.agentId) return AGENTS_OWN;
	return null;
}

/** Fails what the webhook had yet to deliver and, as it is now, no longer wants. */
function dropUnwanted(db: Db, webhook: schema.WebhookRow, now: number): void {
	const d = schema.webhookDeliveries;
	// Only the fields it needs, read where the payload is rather than parsed here.
	const waiting = db
		.select({
			id: d.id,
			event: d.event,
			issueTeam: sql<string | null>`json_extract(${d.payload}, '$.data.issue.teamId')`,
			relatedTeam: sql<string | null>`json_extract(${d.payload}, '$.data.relatedIssue.teamId')`,
			actorId: sql<string | null>`json_extract(${d.payload}, '$.data.actor.id')`,
			actorType: sql<string | null>`json_extract(${d.payload}, '$.data.actor.type')`,
		})
		.from(d)
		.where(and(eq(d.webhookId, webhook.id), eq(d.status, "pending")))
		.all();
	const dropped = new Map<string, string[]>();
	for (const row of waiting) {
		const reason = unwanted(webhook, {
			event: row.event,
			teamIds: [row.issueTeam, row.relatedTeam].filter((team) => typeof team === "string"),
			memberId: row.actorType === "system" ? null : row.actorId,
		});
		if (reason !== null) dropped.set(reason, [...(dropped.get(reason) ?? []), row.id]);
	}
	for (const [error, ids] of dropped) {
		for (let start = 0; start < ids.length; start += ID_CHUNK) {
			db.update(d)
				.set({ status: "failed", error, payload: NO_BODY, nextAttemptAt: null, updatedAt: now })
				.where(and(inArray(d.id, ids.slice(start, start + ID_CHUNK)), eq(d.status, "pending")))
				.run();
		}
	}
}

export function newWebhookSecret(): string {
	return SECRET_PREFIX + toBase64(crypto.getRandomValues(new Uint8Array(24)));
}

function newSecret(): string {
	return newWebhookSecret();
}

/**
 * Seals plaintext rows and reseals rows under the previous key when the object wakes. Rows no
 * key opens are left alone; delivery reports them without exposing what is stored.
 */
export async function maintainWebhookSecrets(
	db: Db,
	sealer: WebhookSealer | null,
	transact: <T>(fn: () => T) => T = (fn) => fn(),
): Promise<void> {
	if (!sealer) return;
	const rows = db
		.select({ id: schema.webhooks.id, secret: schema.webhooks.secret })
		.from(schema.webhooks)
		.all();
	const sealed: { id: string; secret: string }[] = [];
	for (const row of rows) {
		try {
			const plaintext = isSealedSecret(row.secret) ? await sealer.open(row.secret) : row.secret;
			if (isSealedSecret(row.secret) && sealedKeyId(row.secret) === sealer.currentId) continue;
			sealed.push({ id: row.id, secret: await sealer.seal(plaintext) });
		} catch {
			// Delivery gives the actionable failure; a bad row must not keep the workspace asleep.
		}
	}
	// Encryption is asynchronous, so the write itself happens only after every value is ready.
	transact(() => {
		for (const row of sealed) {
			db.update(schema.webhooks)
				.set({ secret: row.secret })
				.where(eq(schema.webhooks.id, row.id))
				.run();
		}
	});
}

function toWebhook({ secret, secretStart, ...row }: schema.WebhookRow): Webhook {
	return {
		...row,
		secretStart: secretStart ?? secret.slice(0, SECRET_PREFIX.length + 4),
	};
}

function toDelivery({ payload: _, ...row }: schema.WebhookDeliveryRow): WebhookDelivery {
	return row;
}

// Delivery, from the alarm.

interface Claim {
	id: string;
	url: string;
	secret: string;
	payload: string;
	attempts: number;
}

type Outcome = {
	ok: boolean;
	responseStatus: number | null;
	error: string | null;
	/** The signing secret could not be opened, so nothing was sent. */
	unreadable?: boolean;
};

/** Runs a write in a storage transaction. Delivery awaits between writes, never inside one. */
export type Transact = <T>(fn: () => T) => T;

/** Sends the deliveries that are due. Returns whether more were due than one round sends. */
export async function deliverDue(
	db: Db,
	transact: Transact,
	sealer: WebhookSealer | null = null,
	tally?: { claimed: number; unreadable: number },
	counter?: SendCounter,
): Promise<boolean> {
	const claims = transact(() => claimDue(db, Date.now(), counter));
	if (tally) tally.claimed = claims.length;
	let next = 0;
	const worker = async () => {
		while (next < claims.length) {
			const claim = claims[next++];
			if (!claim) break;
			// It may have waited behind slow receivers, and in that time its webhook can be paused,
			// changed or deleted, or someone it names can delete their account. It goes as they are now.
			const current = stillToSend(db, claim.id);
			if (current === undefined) continue;
			const outcome = await attempt({ ...claim, ...current }, sealer);
			if (tally && outcome.unreadable) tally.unreadable++;
			transact(() => recordOutcome(db, claim, outcome, Date.now()));
		}
	};
	await Promise.all(Array.from({ length: Math.min(CONCURRENCY, claims.length) }, worker));
	return claims.length === BATCH_SIZE;
}

/** When the next pending delivery is due, if any is. */
export function nextDeliveryAt(db: Db): number | null {
	const row = db
		.select({ at: min(schema.webhookDeliveries.nextAttemptAt) })
		.from(schema.webhookDeliveries)
		.where(eq(schema.webhookDeliveries.status, "pending"))
		.get();
	return row?.at ?? null;
}

/**
 * Drops finished deliveries past their retention, and the bodies of those that finished before
 * bodies went with the last attempt. Runs with compaction.
 */
export function pruneDeliveries(db: Db, now: number): void {
	db.delete(schema.webhookDeliveries)
		.where(
			and(
				ne(schema.webhookDeliveries.status, "pending"),
				lt(schema.webhookDeliveries.updatedAt, now - DELIVERY_RETENTION_MS),
			),
		)
		.run();
	db.update(schema.webhookDeliveries)
		.set({ payload: NO_BODY })
		.where(
			and(
				ne(schema.webhookDeliveries.status, "pending"),
				ne(schema.webhookDeliveries.payload, NO_BODY),
			),
		)
		.run();
}

/** Takes the due deliveries and moves their next attempt out of the way while they are sent. */
export function claimDue(db: Db, now: number, counter?: SendCounter): Claim[] {
	let count = counter?.get<SendCount>(SENDS_KEY) ?? { since: now, sent: 0 };
	if (now - count.since >= HOUR) count = { since: now, sent: 0 };
	const room = counter ? MAX_WEBHOOK_SENDS_PER_HOUR - count.sent : BATCH_SIZE;
	if (room <= 0) {
		// Put off, not dropped, and no attempt counted. The alarm wakes when the hour is over.
		db.update(schema.webhookDeliveries)
			.set({ nextAttemptAt: count.since + HOUR, error: WAITING_ITS_TURN, updatedAt: now })
			.where(
				and(
					eq(schema.webhookDeliveries.status, "pending"),
					lte(schema.webhookDeliveries.nextAttemptAt, now),
				),
			)
			.run();
		return [];
	}
	const due = db
		.select({
			id: schema.webhookDeliveries.id,
			url: schema.webhooks.url,
			secret: schema.webhooks.secret,
			payload: schema.webhookDeliveries.payload,
			attempts: schema.webhookDeliveries.attempts,
		})
		.from(schema.webhookDeliveries)
		.innerJoin(schema.webhooks, eq(schema.webhooks.id, schema.webhookDeliveries.webhookId))
		.where(
			and(
				eq(schema.webhookDeliveries.status, "pending"),
				isNotNull(schema.webhookDeliveries.nextAttemptAt),
				lte(schema.webhookDeliveries.nextAttemptAt, now),
			),
		)
		.orderBy(asc(schema.webhookDeliveries.nextAttemptAt))
		.limit(Math.min(BATCH_SIZE, room))
		.all();
	if (due.length > 0) {
		counter?.put(SENDS_KEY, { since: count.since, sent: count.sent + due.length });
		// The attempt is counted as it is claimed: one that never comes back, as when the object is
		// reset mid-send, still counts, so a send that keeps dying reaches "failed".
		db.update(schema.webhookDeliveries)
			.set({
				nextAttemptAt: now + CLAIM_MS,
				attempts: sql`${schema.webhookDeliveries.attempts} + 1`,
				updatedAt: now,
			})
			.where(
				inArray(
					schema.webhookDeliveries.id,
					due.map((claim) => claim.id),
				),
			)
			.run();
	}
	return due.map((claim) => ({ ...claim, attempts: claim.attempts + 1 }));
}

/**
 * The body a claimed delivery goes out with now, and the URL and secret its webhook has now, or
 * undefined if it should no longer go.
 */
function stillToSend(db: Db, id: string): Pick<Claim, "payload" | "url" | "secret"> | undefined {
	return db
		.select({
			payload: schema.webhookDeliveries.payload,
			url: schema.webhooks.url,
			secret: schema.webhooks.secret,
		})
		.from(schema.webhookDeliveries)
		.innerJoin(schema.webhooks, eq(schema.webhooks.id, schema.webhookDeliveries.webhookId))
		.where(and(eq(schema.webhookDeliveries.id, id), eq(schema.webhookDeliveries.status, "pending")))
		.get();
}

async function attempt(claim: Claim, sealer: WebhookSealer | null): Promise<Outcome> {
	let secret = claim.secret;
	if (isSealedSecret(claim.secret)) {
		try {
			if (!sealer) throw new Error("no key");
			secret = await sealer.open(claim.secret);
		} catch {
			console.error("webhook: signing secret could not be opened", { deliveryId: claim.id });
			return {
				ok: false,
				unreadable: true,
				responseStatus: null,
				error: "The signing secret cannot be opened. Make a new secret for this webhook.",
			};
		}
	}
	const timestamp = Math.floor(Date.now() / 1000);
	try {
		const response = await fetch(claim.url, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"User-Agent": "Gateweave-Track-Webhooks/1",
				"webhook-id": claim.id,
				"webhook-timestamp": String(timestamp),
				"webhook-signature": await sign(secret, claim.id, timestamp, claim.payload),
			},
			body: claim.payload,
			// A redirect could lead anywhere, so it counts as a failure.
			redirect: "manual",
			signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
		});
		await response.body?.cancel();
		return {
			ok: response.ok,
			responseStatus: response.status,
			error: response.ok ? null : `The receiver answered ${response.status}`,
		};
	} catch (error) {
		const timedOut = error instanceof Error && error.name === "TimeoutError";
		return {
			ok: false,
			responseStatus: null,
			error: timedOut
				? `No answer within ${DELIVERY_TIMEOUT_MS / 1000} seconds`
				: `Could not reach the receiver: ${describe(error)}`,
		};
	}
}

function recordOutcome(db: Db, claim: Claim, outcome: Outcome, now: number): void {
	const delay = RETRY_DELAYS_MS[claim.attempts - 1];
	const status = outcome.ok ? "delivered" : delay === undefined ? "failed" : "pending";
	db.update(schema.webhookDeliveries)
		.set({
			status,
			...(status !== "pending" && { payload: NO_BODY }),
			attempts: claim.attempts,
			responseStatus: outcome.responseStatus,
			error: outcome.error,
			nextAttemptAt: status === "pending" && delay !== undefined ? now + delay : null,
			updatedAt: now,
		})
		// Paused or deleted while it was being sent: leave it as that made it.
		.where(
			and(
				eq(schema.webhookDeliveries.id, claim.id),
				eq(schema.webhookDeliveries.status, "pending"),
			),
		)
		.run();
}

/** A Standard Webhooks signature: HMAC-SHA256 of `id.timestamp.body`, keyed by the secret. */
export async function sign(
	secret: string,
	id: string,
	timestamp: number,
	body: string,
): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		fromBase64(secret.slice(SECRET_PREFIX.length)),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(`${id}.${timestamp}.${body}`),
	);
	return `v1,${toBase64(new Uint8Array(mac))}`;
}

function describe(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.slice(0, 200);
}
