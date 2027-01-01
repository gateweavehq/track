import { env } from "cloudflare:workers";
import type { DigestItem, PushNotice, SendResult } from "@gateweave/track-sync-server";
import { and, desc, eq, gt, inArray, notInArray, or } from "drizzle-orm";
import { toBase64Url } from "#/lib/push-services";
import { db, getAuth } from "../auth";
import { schema } from "../db";
import { demoEnabled } from "../demo/mode";
import { clip, newsLine } from "../email/templates";
import { notePushKey } from "../jobs";
import { type PushTarget, readVapidKey, sendWebPush, type VapidKey } from "./webpush";

/**
 * Push notifications: the inbox news a person wants by email, on the devices they turned push on
 * in, as it happens. The workspace's Durable Object decides what is news and when (sync-server's
 * `takeDuePushes`); this sends it to the browsers in `push_subscription`.
 */

/** A person's devices. More is past any real use, and would let one account fill the table. */
const MAX_DEVICES = 20;
/** Of a burst of news, only the newest is pushed; the inbox has the rest. */
const MAX_ITEMS = 5;
/** A device that stays off longer than this gets the news by email instead. */
const TTL_SECONDS = 24 * 60 * 60;

const encoder = new TextEncoder();

/**
 * The key read from the setting, or null for one that can't be used. Only a finished key is kept, never its promise: the
 * runtime settles a promise only in the request that made it, so one from a cancelled request would
 * leave every later request waiting. Requests at the same moment each make their own.
 */
let cached: { setting: string; key: VapidKey | null; until: number } | undefined;
/** A setting that can't be used is read and noted again after this, before the note runs out. */
const BAD_KEY_MS = 12 * 60 * 60 * 1000;

/** The server's push key, or null where push is off: no `PUSH_VAPID_KEY`, or the public demo. */
export async function pushKey(): Promise<VapidKey | null> {
	const setting = env.PUSH_VAPID_KEY;
	if (!setting || demoEnabled()) return null;
	if (cached?.setting === setting && Date.now() < cached.until) return cached.key;
	const key = await readVapidKey(setting).catch((error: unknown) => {
		// The message says what is wrong with the setting, never the key.
		console.error("push: off,", error instanceof Error ? error.message : "unreadable key");
		return null;
	});
	cached = { setting, key, until: key ? Number.POSITIVE_INFINITY : Date.now() + BAD_KEY_MS };
	await notePushKey(db, key !== null);
	return key;
}

/** The public key browsers subscribe with, or null where push is off. */
export async function pushPublicKey(): Promise<string | null> {
	return (await pushKey())?.publicKey ?? null;
}

/**
 * Saves a browser's subscription for whoever is signed in, tied to this session. A browser that
 * saves again replaces its row, and so does someone else who signed in there and holds its keys.
 * False without a session, where push is off, or for another person's address without its keys.
 */
export async function savePushDevice(request: Request, device: PushTarget): Promise<boolean> {
	if (!(await pushKey())) return false;
	const session = await getAuth().api.getSession({ headers: request.headers });
	if (!session) return false;
	const table = schema.pushSubscription;
	const row = {
		endpoint: device.endpoint,
		userId: session.user.id,
		sessionId: session.session.id,
		p256dh: device.p256dh,
		auth: device.auth,
		savedAt: Date.now(),
	};
	const saved = await db
		.insert(table)
		.values(row)
		.onConflictDoUpdate({
			target: table.endpoint,
			set: row,
			setWhere: or(
				eq(table.userId, session.user.id),
				and(eq(table.p256dh, device.p256dh), eq(table.auth, device.auth)),
			),
		})
		.returning({ endpoint: table.endpoint })
		.all();
	if (saved.length === 0) return false;
	const newest = db
		.select({ endpoint: table.endpoint })
		.from(table)
		.where(eq(table.userId, session.user.id))
		.orderBy(desc(table.savedAt))
		.limit(MAX_DEVICES);
	await db
		.delete(table)
		.where(and(eq(table.userId, session.user.id), notInArray(table.endpoint, newest)))
		.run();
	return true;
}

/** Forgets a browser's subscription, if it is the signed-in person's. */
export async function removePushDevice(request: Request, endpoint: string): Promise<void> {
	const session = await getAuth().api.getSession({ headers: request.headers });
	if (!session) return;
	const table = schema.pushSubscription;
	await db
		.delete(table)
		.where(and(eq(table.endpoint, endpoint), eq(table.userId, session.user.id)))
		.run();
}

/** What a device shows for one piece of news, and the topic that replaces older news on it. */
export async function pushMessage(
	workspaceId: string,
	slug: string,
	item: DigestItem,
): Promise<{ text: string; topic: string }> {
	// Titles, names and comments are typed by members, and a request's title by anyone who can reach
	// its form or address, so they are kept short and on one line, as in email.
	const quote = item.comment === null ? "" : `\n${clip(item.comment, 200)}`;
	const tag = `${workspaceId}/${item.issue.key}`;
	const text = JSON.stringify({
		title: `${item.issue.key} ${clip(item.issue.title, 120)}`,
		body: `${newsLine(item, item.issue.key)}${quote}`,
		url: `/${encodeURIComponent(slug)}/issue/${item.issue.key}`,
		tag,
	});
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(tag));
	return { text, topic: toBase64Url(new Uint8Array(digest)).slice(0, 32) };
}

/**
 * Pushes a member's news, for the workspace's Durable Object. D1 has the last word on where it
 * goes: only to devices whose session is still live, of someone still in the workspace. A device
 * the push service no longer knows is forgotten.
 */
export async function pushInboxNews(notice: PushNotice): Promise<SendResult> {
	const key = await pushKey();
	if (!key) return "skipped";
	const now = Date.now();
	const table = schema.pushSubscription;
	const devices = await db
		.select({
			endpoint: table.endpoint,
			p256dh: table.p256dh,
			auth: table.auth,
			slug: schema.organization.slug,
		})
		.from(table)
		.innerJoin(schema.session, eq(schema.session.id, table.sessionId))
		.innerJoin(
			schema.member,
			and(
				eq(schema.member.userId, table.userId),
				eq(schema.member.organizationId, notice.workspace.id),
			),
		)
		.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
		.where(and(eq(table.userId, notice.member.id), gt(schema.session.expiresAt, new Date(now))))
		.all();
	const [first] = devices;
	if (!first) return "skipped";

	const messages = await Promise.all(
		notice.items
			.slice(0, MAX_ITEMS)
			.map((item) => pushMessage(notice.workspace.id, first.slug, item)),
	);
	// Push services want a way to reach whoever sends: the deployment's address.
	const subject = notice.workspace.origin;
	const gone: string[] = [];
	let sent = 0;
	let failed = 0;
	await Promise.all(
		devices.map(async (device) => {
			for (const message of messages) {
				const outcome = await sendWebPush(device, message.text, {
					key,
					subject,
					topic: message.topic,
					ttl: TTL_SECONDS,
					now,
				}).catch((error: unknown) => {
					// The endpoint is a device's address, so it stays out of the logs.
					console.error("push: not sent,", error instanceof Error ? error.message : "failed");
					return "failed" as const;
				});
				if (outcome === "sent") sent++;
				if (outcome === "failed") failed++;
				if (outcome === "gone") {
					gone.push(device.endpoint);
					return;
				}
			}
		}),
	);
	if (gone.length > 0) await db.delete(table).where(inArray(table.endpoint, gone)).run();
	// No device took any of it, for a reason of ours or the service's: the alarm counts that.
	if (sent > 0) return undefined;
	if (failed > 0) throw new Error("push: no device took the news");
	return "skipped";
}
