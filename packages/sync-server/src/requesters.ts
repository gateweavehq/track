import { INTAKE_EMAIL_ACTOR_ID, userText, type WebhookActor } from "@gateweave/track-protocol";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import * as schema from "./db/schema";
import { emailDeliveryId } from "./email-deliveries";
import { notifyOfReply } from "./inbox";
import { ChangeSet, type WriteResult } from "./log";
import { indexComment } from "./search";
import { type Db, toComment } from "./state";
import { isSealedSecret, sealedKeyId, type WebhookSealer } from "./webhook-secrets";
import { queueDeliveries } from "./webhooks";

const EMAIL_ACTOR: WebhookActor = { id: INTAKE_EMAIL_ACTOR_ID, name: "Email", type: "system" };

/** A reply key: longer than a team's intake key, so one address never reads as the other. */
const REPLY_KEY = /^[a-z2-7]{26}$/;

/** A decision on a request, for the person who filed it through a form or by email. */
export interface RequesterNotice {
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
		.values({ issueId, ...requester, createdAt: now })
		.run();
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

/** Forgets who filed a deleted request, so nobody is told of it. */
export function forgetRequester(db: Db, issueId: string): void {
	db.delete(schema.requesters).where(eq(schema.requesters.issueId, issueId)).run();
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
 * only rows whose decision has not changed since, and a changed one is swept again next time.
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

/** The key a notice's reply address carries, with what the requester's row stores for it. */
export interface PreparedReplyKey {
	plaintext: string;
	stored: string;
	/** The row's key was sealed under a key this deployment no longer has, so a new one replaced it. */
	replaced: boolean;
}

/**
 * Prepares the reply key of one notice outside the write transaction: the row's key opened, or a
 * new one, sealed for storage where the deployment seals. A stored key no key of this deployment
 * opens is never used — the notice would carry an address whose replies nothing could file — so
 * a new key replaces it, and the addresses in emails already sent die with the lost key, as they
 * would however the row was handled. This fails closed: nothing the row held is exposed or used.
 */
export async function prepareReplyKey(
	stored: string | null,
	sealer: WebhookSealer | null,
): Promise<PreparedReplyKey> {
	let plaintext: string;
	let replaced = false;
	if (stored !== null && sealer && isSealedSecret(stored)) {
		try {
			plaintext = await sealer.open(stored);
			if (sealedKeyId(stored) === sealer.currentId) {
				return { plaintext, stored, replaced: false };
			}
		} catch {
			plaintext = newReplyKey();
			replaced = true;
		}
	} else if (stored !== null) {
		plaintext = stored;
	} else {
		plaintext = newReplyKey();
	}
	return { plaintext, stored: sealer ? await sealer.seal(plaintext) : plaintext, replaced };
}

/**
 * Writes the sweep of the decisions read before, each with its prepared key: every notice goes
 * once. The email goes after the transaction, so a failure loses it rather than sending it
 * twice, as inbox digests do. A row whose decision changed since the read is left for the next
 * sweep. The requester stays, with the key of the address their reply goes to, until the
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
			.set({ notice: null, reply: null, replyKey: key.stored })
			.where(
				and(eq(schema.requesters.issueId, requester.issueId), eq(schema.requesters.notice, notice)),
			)
			.returning({ issueId: schema.requesters.issueId })
			.get();
		if (!updated) continue;
		notices.push({
			workspaceId: requester.workspaceId,
			email: requester.email,
			accepted: requester.notice === "accepted",
			reply: requester.reply,
			request: { title },
			team,
			replyKey: key.plaintext,
		});
	}
	return notices;
}

/** A reply to a decision, as the email gateway passes it on, once its address checks out. */
export const requesterReply = z.object({
	key: z.string().max(64),
	/** Who sent it, which must be whom the decision went to. */
	from: z.email().max(254),
	/** The reply's own text, quotes taken out, as Markdown. */
	body: userText.trim().min(1).max(100_000),
	/** Which mail it is, so one delivered again files nothing more. */
	deliveryId: emailDeliveryId.nullable().default(null),
});
export type RequesterReply = z.infer<typeof requesterReply>;

/** Who may reply where: a reply key and the address the reply came from. */
export interface ReplyAddress {
	key: string;
	from: string;
}

/**
 * The request a reply to `key` would be filed on, with the address its decision went to, the only
 * one whose replies it takes. Null for a key no request has, or a deleted request. Reads only.
 * Where the deployment seals, stored keys no longer compare in SQL, so each row's key opens in
 * memory — one no key of this deployment opens simply never matches, which fails the reply
 * closed without exposing what is stored.
 */
export async function findReplyRequest(
	db: Db,
	key: string,
	sealer: WebhookSealer | null = null,
): Promise<{ id: string; email: string } | null> {
	if (!REPLY_KEY.test(key)) return null;
	const rows = db
		.select()
		.from(schema.requesters)
		.where(isNotNull(schema.requesters.replyKey))
		.all();
	let requester: typeof schema.requesters.$inferSelect | null = null;
	for (const row of rows) {
		const stored = row.replyKey;
		if (stored === null) continue;
		let plaintext: string | null = stored;
		if (sealer && isSealedSecret(stored)) {
			try {
				plaintext = await sealer.open(stored);
			} catch {
				continue;
			}
		}
		if (plaintext === key) {
			requester = row;
			break;
		}
	}
	if (!requester) return null;
	const issue = db
		.select({ id: schema.issues.id })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, requester.issueId), isNull(schema.issues.deletedAt)))
		.get();
	return issue ? { id: issue.id, email: requester.email } : null;
}

/**
 * The request a reply to `key` from `from` would be filed on, or null for a key no request has,
 * another sender, or a deleted request. Reads only.
 */
export async function findReplyTarget(
	db: Db,
	{ key, from }: ReplyAddress,
	sealer: WebhookSealer | null = null,
): Promise<{ id: string } | null> {
	const request = await findReplyRequest(db, key, sealer);
	if (!request || request.email !== from.trim().toLowerCase()) return null;
	return { id: request.id };
}

/**
 * Files a requester's reply to a decision as a comment on their request, by Email, as the
 * request itself was. The key admits it, and only from the address the decision went to. It
 * mentions nobody, as a stranger's text never does, but the people who follow the request hear of
 * it. Null for a key no request has, another sender, or a deleted request. Runs in one
 * transaction.
 */
export function fileReply(
	db: Db,
	reply: RequesterReply,
	issue: { id: string },
	now: number,
): WriteResult & { commentId: string } {
	const changes = new ChangeSet(db, EMAIL_ACTOR.id, now);
	const row: schema.CommentRow = {
		id: crypto.randomUUID(),
		issueId: issue.id,
		authorId: EMAIL_ACTOR.id,
		body: reply.body,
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
 * Seals plaintext reply keys and reseals ones under the previous key when the object wakes, as
 * webhook secrets are. Rows no key opens are left alone: their replies fail closed, and the
 * notice sweep leaves them waiting rather than mailing an address nothing can file to.
 */
export async function maintainReplyKeys(
	db: Db,
	sealer: WebhookSealer | null,
	transact: <T>(fn: () => T) => T = (fn) => fn(),
): Promise<void> {
	if (!sealer) return;
	const rows = db
		.select({ issueId: schema.requesters.issueId, replyKey: schema.requesters.replyKey })
		.from(schema.requesters)
		.where(isNotNull(schema.requesters.replyKey))
		.all();
	const sealed: { issueId: string; replyKey: string }[] = [];
	for (const row of rows) {
		if (row.replyKey === null) continue;
		try {
			const plaintext = isSealedSecret(row.replyKey)
				? await sealer.open(row.replyKey)
				: row.replyKey;
			if (isSealedSecret(row.replyKey) && sealedKeyId(row.replyKey) === sealer.currentId) {
				continue;
			}
			sealed.push({ issueId: row.issueId, replyKey: await sealer.seal(plaintext) });
		} catch {
			// A bad row must not keep the workspace asleep; its replies fail closed on their own.
		}
	}
	transact(() => {
		for (const row of sealed) {
			db.update(schema.requesters)
				.set({ replyKey: row.replyKey })
				.where(eq(schema.requesters.issueId, row.issueId))
				.run();
		}
	});
}

function newReplyKey(): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
	const bytes = crypto.getRandomValues(new Uint8Array(26));
	return Array.from(bytes, (byte) => alphabet[byte % 32]).join("");
}
