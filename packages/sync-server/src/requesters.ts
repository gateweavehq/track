import {
	INTAKE_EMAIL_ACTOR_ID,
	MENTION_SCHEME,
	renameMentions,
	type WebhookActor,
} from "@gateweave/track-protocol";
import { email, maxChars, minChars, userText } from "@gateweave/track-protocol/valibot";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import * as v from "valibot";
import * as schema from "./db/schema";
import { emailDeliveryId } from "./email-deliveries";
import { notifyOfReply } from "./inbox";
import { ChangeSet, type WriteResult } from "./log";
import { indexComment } from "./search";
import { type Db, isForgotten, toComment } from "./state";
import { isSealedSecret, sealedKeyId, type WebhookSealer } from "./webhook-secrets";
import { queueDeliveries } from "./webhooks";

const EMAIL_ACTOR: WebhookActor = { id: INTAKE_EMAIL_ACTOR_ID, name: "Email", type: "system" };

/** A reply key: longer than a team's intake key, so one address never reads as the other. */
const REPLY_KEY = /^[a-z2-7]{26}$/;

/** A decision on a request, for the person who filed it through a form or by email. */
export interface RequesterNotice {
	/** The request the decision is on. */
	issueId: string;
	workspaceId: string;
	email: string;
	accepted: boolean;
	/** What the person who declined it wrote back, as Markdown. */
	reply: string | null;
	request: { title: string };
	team: string;
	/** The secret of the address where the requester's reply to this email becomes a comment. */
	replyKey: string;
}

/** Notes who filed a request, to tell them of the decision on it. */
export function recordRequester(
	db: Db,
	issueId: string,
	requester: { workspaceId: string; email: string },
	now: number,
): void {
	db.insert(schema.requesters)
		.values({ issueId, ...requester, email: sameAddress(requester.email), createdAt: now })
		.run();
}

/**
 * An address as replies are matched against it: trimmed and in lower case. Requests filed
 * before addresses were stored this way may still hold capitals, so both sides go through it.
 */
function sameAddress(address: string): string {
	return address.trim().toLowerCase();
}

/**
 * Marks the decision on a request to be emailed to whoever filed it, if they left an address.
 * Returns whether there is someone to tell, so the write wakes the alarm.
 */
export function noteDecision(
	db: Db,
	issueId: string,
	accepted: boolean,
	reply: string | null,
): boolean {
	const row = db
		.update(schema.requesters)
		.set({ notice: accepted ? "accepted" : "declined", reply: accepted ? null : reply })
		.where(eq(schema.requesters.issueId, issueId))
		.returning()
		.get();
	return row !== undefined;
}

/**
 * Keeps that a decision's email did not go, with its reply, for a person to send it once more. A
 * newer decision that waits for the sweep keeps its own reply. Somebody named in the reply may have
 * deleted their account while the email was on its way, so their name is taken out again.
 */
export function keepUnsent(db: Db, issueId: string, unsent: UnsentNotice, reply: string | null) {
	let text = reply;
	if (text?.includes(MENTION_SCHEME)) {
		for (const member of db.select().from(schema.members).all()) {
			if (isForgotten(member))
				text = renameMentions(text, { id: member.userId, name: member.name });
		}
	}
	setReply(db, issueId, text);
	const row = { key: unsentKey(issueId), value: JSON.stringify(unsent) };
	db.insert(schema.meta)
		.values(row)
		.onConflictDoUpdate({ target: schema.meta.key, set: { value: row.value } })
		.run();
}

/** The email went, so neither the note nor the reply is kept. */
export function forgetUnsent(db: Db, issueId: string): void {
	setReply(db, issueId, null);
	db.delete(schema.meta)
		.where(eq(schema.meta.key, unsentKey(issueId)))
		.run();
}

/** The decision on a request whose email did not go. */
export function readUnsent(db: Db, issueId: string): UnsentNotice | null {
	const row = db
		.select()
		.from(schema.meta)
		.where(eq(schema.meta.key, unsentKey(issueId)))
		.get();
	return row ? (JSON.parse(row.value) as UnsentNotice) : null;
}

/**
 * A decision whose email did not go, by issue in `meta`, so that it moves with the workspace. Its
 * reply stays in the requester's row, which goes with the request.
 */
export interface UnsentNotice {
	accepted: boolean;
	at: number;
}
const unsentKey = (issueId: string) => `requester-unsent:${issueId}`;

function setReply(db: Db, issueId: string, reply: string | null): void {
	db.update(schema.requesters)
		.set({ reply })
		.where(and(eq(schema.requesters.issueId, issueId), isNull(schema.requesters.notice)))
		.run();
}

/** Forgets who filed a deleted request, so nobody is told of it. */
export function forgetRequester(db: Db, issueId: string): void {
	db.delete(schema.requesters).where(eq(schema.requesters.issueId, issueId)).run();
	db.delete(schema.meta)
		.where(eq(schema.meta.key, unsentKey(issueId)))
		.run();
}

/** Whether a decision waits to be emailed. */
export function hasRequesterNotices(db: Db): boolean {
	return (
		db
			.select({ issueId: schema.requesters.issueId })
			.from(schema.requesters)
			.where(isNotNull(schema.requesters.notice))
			.get() !== undefined
	);
}

/** A decision waiting to be emailed, as it stands when the sweep first reads it. */
export interface RequesterNoticeRow {
	requester: typeof schema.requesters.$inferSelect;
	title: string;
	team: string;
}

/**
 * Reads the decisions waiting to be emailed. Sealing is asynchronous, so the sweep reads in one
 * transaction, prepares the keys beside it and writes in another: `writeRequesterNotices` takes
 * only rows whose decision still is exactly what was read, and a changed one is swept again next
 * time.
 */
export function readRequesterNotices(db: Db): RequesterNoticeRow[] {
	return db
		.select({
			requester: schema.requesters,
			title: schema.issues.title,
			team: schema.teams.name,
		})
		.from(schema.requesters)
		.innerJoin(schema.issues, eq(schema.issues.id, schema.requesters.issueId))
		.innerJoin(schema.teams, eq(schema.teams.id, schema.issues.teamId))
		.where(isNotNull(schema.requesters.notice))
		.all();
}

/** Who filed one request, with its title and team, whatever the state of its notice. */
export function readRequester(db: Db, issueId: string): RequesterNoticeRow | undefined {
	return db
		.select({
			requester: schema.requesters,
			title: schema.issues.title,
			team: schema.teams.name,
		})
		.from(schema.requesters)
		.innerJoin(schema.issues, eq(schema.issues.id, schema.requesters.issueId))
		.innerJoin(schema.teams, eq(schema.teams.id, schema.issues.teamId))
		.where(eq(schema.requesters.issueId, issueId))
		.get();
}

/** The key a notice's reply address carries, with what the requester's row stores for it. */
export interface PreparedReplyKey {
	plaintext: string;
	stored: string;
	/** SHA-256 of the plaintext, what a presented key looks its row up by. */
	digest: string;
}

/** SHA-256 of a reply key in hex, so a presented key finds its row on the index. */
export async function replyKeyDigest(plaintext: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(plaintext));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Prepares the reply key of one notice outside the write transaction: the row's key opened, or a
 * new one, sealed for storage where the deployment seals. Null when the row's key cannot be used:
 * a sealed envelope is recognized before any other reading of it, so with no usable sealer — the
 * key never set or set invalid — or no key of this deployment opening it, the notice waits for a
 * deployment that opens it rather than mailing an address nothing could file a reply to. Nothing
 * the row held is exposed or used.
 */
export async function prepareReplyKey(
	stored: string | null,
	sealer: WebhookSealer | null,
): Promise<PreparedReplyKey | null> {
	let plaintext: string;
	if (stored !== null && isSealedSecret(stored)) {
		if (!sealer) return null;
		try {
			plaintext = await sealer.open(stored);
		} catch {
			return null;
		}
		if (sealedKeyId(stored) === sealer.currentId) {
			return { plaintext, stored, digest: await replyKeyDigest(plaintext) };
		}
	} else if (stored !== null) {
		plaintext = stored;
	} else {
		plaintext = newReplyKey();
	}
	return {
		plaintext,
		stored: sealer ? await sealer.seal(plaintext) : plaintext,
		digest: await replyKeyDigest(plaintext),
	};
}

/**
 * Writes the sweep of the decisions read before, each with its prepared key: every notice goes
 * once. The email goes after the transaction, so a failure loses it rather than sending it
 * twice, as inbox digests do. The claim is exact: a row whose decision, reply text or stored key
 * changed at all since the read is left for the next sweep, so an updated decision never mails as
 * the read one. The requester stays, with the key of the address their reply goes to, until the
 * request is deleted.
 */
export function writeRequesterNotices(
	db: Db,
	rows: RequesterNoticeRow[],
	keys: Map<string, PreparedReplyKey>,
): RequesterNotice[] {
	const notices: RequesterNotice[] = [];
	for (const { requester, title, team } of rows) {
		const key = keys.get(requester.issueId);
		const notice = requester.notice;
		if (!key || notice === null) continue;
		const updated = db
			.update(schema.requesters)
			.set({ notice: null, reply: null, replyKey: key.stored, replyKeyHash: key.digest })
			.where(
				and(
					eq(schema.requesters.issueId, requester.issueId),
					eq(schema.requesters.notice, notice),
					requester.reply === null
						? isNull(schema.requesters.reply)
						: eq(schema.requesters.reply, requester.reply),
					requester.replyKey === null
						? isNull(schema.requesters.replyKey)
						: eq(schema.requesters.replyKey, requester.replyKey),
				),
			)
			.returning({ issueId: schema.requesters.issueId })
			.get();
		if (!updated) continue;
		notices.push({
			issueId: requester.issueId,
			workspaceId: requester.workspaceId,
			email: requester.email,
			accepted: notice === "accepted",
			reply: requester.reply,
			request: { title },
			team,
			replyKey: key.plaintext,
		});
	}
	return notices;
}

/** A reply to a decision, as the email gateway passes it on, once its address checks out. */
export const requesterReply = v.object({
	key: v.pipe(v.string(), maxChars(64)),
	/** Who sent it, which must be whom the decision went to. */
	from: v.pipe(email(), maxChars(254)),
	/** The reply's own text, quotes taken out, as Markdown, trimmed before its length counts. */
	body: v.pipe(userText, v.trim(), minChars(1), maxChars(100_000)),
	/** Which mail it is, so one delivered again files nothing more. Left out, null. */
	deliveryId: v.optional(v.nullable(emailDeliveryId), null),
});
export type RequesterReply = v.InferOutput<typeof requesterReply>;

/** Who may reply where: a reply key and the address the reply came from. */
export interface ReplyAddress {
	key: string;
	from: string;
}

/** The request a reply key admits to, with what its row held when it was read. */
export interface ReplyResolution {
	id: string;
	email: string;
	/** The row's stored key as read, so the write can tell the row unchanged since. */
	storedKey: string;
}

/**
 * The request a reply to `key` would be filed on, with the address its decision went to, the only
 * one whose replies it takes. Null for a key no request has, or a deleted request. Reads only.
 * The lookup is one indexed equality on the key's digest, however many requests the workspace
 * holds. Rows not yet backfilled — a window the wake pass drains — fall back to a bounded scan of
 * just those rows, opening their seals where needed; one no key of this deployment opens simply
 * never matches, which fails the reply closed without exposing what is stored.
 */
export async function findReplyRequest(
	db: Db,
	key: string,
	sealer: WebhookSealer | null,
): Promise<ReplyResolution | null> {
	if (!REPLY_KEY.test(key)) return null;
	const digest = await replyKeyDigest(key);
	// Two indexed probes, never a scan: the digest of a backfilled row, then the exact key a
	// legacy plaintext row still stores — `reply_key`'s unique index answers both in one read
	// however many the workspace holds. A sealed row still waiting for its digest is the
	// backfill's repair work, not a reason to enumerate rows on a request.
	const candidates = db
		.select()
		.from(schema.requesters)
		.where(eq(schema.requesters.replyKeyHash, digest))
		.all();
	if (!candidates.length) {
		candidates.push(
			...db
				.select()
				.from(schema.requesters)
				.where(and(eq(schema.requesters.replyKey, key), isNull(schema.requesters.replyKeyHash)))
				.all(),
		);
	}
	let requester: typeof schema.requesters.$inferSelect | null = null;
	let plaintext: string | null = null;
	for (const row of candidates) {
		const stored = row.replyKey;
		if (stored === null) continue;
		if (isSealedSecret(stored)) {
			// A stored envelope is never a key, whatever the deployment: without a sealer that
			// opens it the row simply misses, so ciphertext cannot pass for a plaintext key.
			if (!sealer) continue;
			try {
				const opened = await sealer.open(stored);
				if (opened === key) {
					requester = row;
					plaintext = opened;
					break;
				}
			} catch {}
		} else if (stored === key) {
			requester = row;
			plaintext = stored;
			break;
		}
	}
	if (!requester || plaintext === null || requester.replyKey === null) return null;
	// A deleted request no longer has a reply target at all, so the read answers as the write
	// guard would — and discloses nothing about the address behind the key.
	const issue = db
		.select({ id: schema.issues.id })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, requester.issueId), isNull(schema.issues.deletedAt)))
		.get();
	if (!issue) return null;
	return { id: requester.issueId, email: requester.email, storedKey: requester.replyKey };
}

/**
 * The request a reply to `key` from `from` would be filed on, or null for a key no request has,
 * another sender, or a deleted request. Reads only.
 */
export async function findReplyTarget(
	db: Db,
	{ key, from }: ReplyAddress,
	sealer: WebhookSealer | null = null,
): Promise<ReplyResolution | null> {
	const request = await findReplyRequest(db, key, sealer);
	if (!request || sameAddress(request.email) !== sameAddress(from)) return null;
	return request;
}

/**
 * Files a requester's reply to a decision as a comment on their request, by Email, as the
 * request itself was. The key admits it, and only from the address the decision went to. It
 * mentions nobody, as a stranger's text never does, but the people who follow the request hear of
 * it. Runs inside the write transaction, so the resolution is validated again against the row as
 * it stands now: the same requester, the same sender and the same stored key, or the write is
 * refused — a removal or rotation since the key was opened cannot authorize a stale write. Null
 * for a resolution that no longer holds, or a deleted request.
 */
export function fileReply(
	db: Db,
	reply: RequesterReply,
	resolution: ReplyResolution,
	now: number,
): (WriteResult & { commentId: string }) | null {
	const requester = db
		.select()
		.from(schema.requesters)
		.where(eq(schema.requesters.issueId, resolution.id))
		.get();
	if (
		!requester ||
		requester.replyKey !== resolution.storedKey ||
		sameAddress(requester.email) !== sameAddress(reply.from)
	) {
		return null;
	}
	const issue = db
		.select({ id: schema.issues.id })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, resolution.id), isNull(schema.issues.deletedAt)))
		.get();
	if (!issue) return null;

	const changes = new ChangeSet(db, EMAIL_ACTOR.id, now);
	const row: schema.CommentRow = {
		id: crypto.randomUUID(),
		issueId: issue.id,
		authorId: EMAIL_ACTOR.id,
		body: reply.body,
		routing: null,
		idempotencyFingerprint: null,
		via: null,
		closedAt: null,
		createdAt: now,
		updatedAt: now,
		deletedAt: null,
	};
	db.insert(schema.comments).values(row).run();
	indexComment(db, row);
	changes.put("comment", toComment(row));
	changes.events.push({ type: "comment.created", comment: row });
	const wake = notifyOfReply(db, changes, issue.id, row.id);
	const result = changes.result();
	const queued = queueDeliveries(db, EMAIL_ACTOR, changes.events, result.version, now);
	return { ...result, queued, wake, commentId: row.id };
}

/**
 * Keeps the reply keys usable at rest when the object wakes: plaintext keys seal where the
 * deployment seals, ones under the previous key reseal under the current, and every row's digest
 * backfills — the lookup index needs no sealer, so that part runs even where nothing seals. Rows
 * no key opens are left alone: their replies fail closed, and the notice sweep leaves them
 * waiting rather than mailing an address nothing can file to.
 */
/**
 * One page of the key backfill, paged by rowid from `cursor`. Paging is what bounds a cold
 * start: each run reads at most `limit` rows and the cursor — a durable progress marker the
 * caller persists — carries the work across alarms. A row nothing opens is skipped where it
 * stands and retried on the next pass, never sooner, so a run of unreadable rows cannot
 * consume every batch nor keep the alarm immediate. Rows still waiting reply through the
 * indexed legacy lookup meanwhile, so no reply is dropped while an old workspace catches up.
 * Answers the cursor for the next run and whether a further page may remain.
 */
export async function maintainReplyKeys(
	db: Db,
	sealer: WebhookSealer | null,
	transact: <T>(fn: () => T) => T = (fn) => fn(),
	cursor = 0,
	limit = 100,
): Promise<{ cursor: number; more: boolean }> {
	// The page binds before the key filter: at most `limit` rows of the table are read however
	// sparse the keyed ones are, so a long keyless history cannot widen a single read.
	const rows = db
		.select({
			issueId: schema.requesters.issueId,
			replyKey: schema.requesters.replyKey,
			replyKeyHash: schema.requesters.replyKeyHash,
			rowid: sql<number>`rowid`,
		})
		.from(schema.requesters)
		.where(sql`rowid > ${cursor}`)
		.orderBy(sql`rowid`)
		.limit(limit)
		.all();
	if (!rows.length) {
		// The pass is complete; start the next one from the beginning when it comes.
		return { cursor: 0, more: false };
	}
	const updates: {
		issueId: string;
		replyKey: string;
		replyKeyHash: string;
		oldKey: string;
		oldHash: string | null;
	}[] = [];
	for (const row of rows) {
		if (row.replyKey === null) continue;
		// A row already stored as this deployment keeps it needs no opening: sealed under the
		// current key where it seals, plaintext where it does not, either way with its digest.
		const upToDate =
			row.replyKeyHash !== null &&
			(sealer
				? isSealedSecret(row.replyKey) && sealedKeyId(row.replyKey) === sealer.currentId
				: !isSealedSecret(row.replyKey));
		if (upToDate) continue;
		let plaintext: string;
		if (isSealedSecret(row.replyKey)) {
			if (!sealer) continue;
			try {
				plaintext = await sealer.open(row.replyKey);
			} catch {
				// A bad row must not keep the workspace asleep; the next pass retries it.
				continue;
			}
		} else {
			plaintext = row.replyKey;
		}
		const digest = await replyKeyDigest(plaintext);
		let stored = row.replyKey;
		if (sealer) {
			const reseal = !isSealedSecret(stored) || sealedKeyId(stored) !== sealer.currentId;
			if (reseal) stored = await sealer.seal(plaintext);
		}
		if (stored === row.replyKey && row.replyKeyHash === digest) continue;
		updates.push({
			issueId: row.issueId,
			replyKey: stored,
			replyKeyHash: digest,
			oldKey: row.replyKey,
			oldHash: row.replyKeyHash,
		});
	}
	transact(() => {
		for (const row of updates) {
			// The reads above span awaits, so a notice may have replaced the key meanwhile: write
			// only over exactly the row that was read, and leave a replaced one to the next pass.
			db.update(schema.requesters)
				.set({ replyKey: row.replyKey, replyKeyHash: row.replyKeyHash })
				.where(
					and(
						eq(schema.requesters.issueId, row.issueId),
						eq(schema.requesters.replyKey, row.oldKey),
						row.oldHash === null
							? isNull(schema.requesters.replyKeyHash)
							: eq(schema.requesters.replyKeyHash, row.oldHash),
					),
				)
				.run();
		}
	});
	const last = rows[rows.length - 1]?.rowid ?? cursor;
	if (rows.length < limit) {
		// A short page is the end of the table: the pass is complete, and the next one starts
		// over — which is also when the rows this pass could not read get their bounded retry.
		return { cursor: 0, more: false };
	}
	return { cursor: last, more: true };
}

function newReplyKey(): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
	const bytes = crypto.getRandomValues(new Uint8Array(26));
	return Array.from(bytes, (byte) => alphabet[byte % 32]).join("");
}
