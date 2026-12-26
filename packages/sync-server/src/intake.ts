import {
	INTAKE_EMAIL_ACTOR_ID,
	INTAKE_FORM_ACTOR_ID,
	type WebhookActor,
} from "@gateweave/track-protocol";
import { email, maxChars, minChars, userText } from "@gateweave/track-protocol/valibot";
import { and, eq, isNull, sql } from "drizzle-orm";
import * as v from "valibot";
import * as schema from "./db/schema";
import { emailDeliveryId } from "./email-deliveries";
import { notifyOfRequest } from "./inbox";
import { ChangeSet, type WriteResult } from "./log";
import { recordRequester } from "./requesters";
import { indexIssue } from "./search";
import { type Db, isOutboundExcluded, toReplicaIssue } from "./state";
import { defaultStatusKey, isClosedStatus } from "./statuses";
import { isSealedSecret, sealedKeyId, type WebhookSealer } from "./webhook-secrets";
import { queueDeliveries } from "./webhooks";

/**
 * The ways in for people who are not members: a team's public request form, and its intake
 * email address. Each has a secret key, which the Durable Object makes when an admin turns it on.
 */
const CHANNELS = {
	form: {
		key: /^[0-9a-f]{32}$/,
		column: schema.teams.intakeFormKey,
		hashColumn: schema.teams.intakeFormKeyHash,
		stored: (row: schema.TeamRow) => row.intakeFormKey,
		hash: (row: schema.TeamRow) => row.intakeFormKeyHash,
		actor: { id: INTAKE_FORM_ACTOR_ID, name: "Request form", type: "system" },
	},
	email: {
		key: /^[a-z2-7]{16}$/,
		column: schema.teams.intakeEmailKey,
		hashColumn: schema.teams.intakeEmailKeyHash,
		stored: (row: schema.TeamRow) => row.intakeEmailKey,
		hash: (row: schema.TeamRow) => row.intakeEmailKeyHash,
		actor: { id: INTAKE_EMAIL_ACTOR_ID, name: "Email", type: "system" },
	},
} satisfies Record<
	string,
	{
		key: RegExp;
		column: unknown;
		hashColumn: unknown;
		stored: unknown;
		hash: unknown;
		actor: WebhookActor;
	}
>;

export type IntakeChannel = keyof typeof CHANNELS;

/**
 * A request as a gateway passes it on, once it has checked who may send it: Turnstile for the
 * form, a rate limit for email. The gateway also picks where it goes in the manual order, as
 * MCP's tools do.
 */
export const intakeRequest = v.object({
	via: v.picklist(["form", "email"]),
	key: v.pipe(v.string(), maxChars(64)),
	title: v.pipe(userText, v.trim(), minChars(1), maxChars(512)),
	/** Null for none; left out, the request is refused, as before. */
	description: v.nullable(v.pipe(userText, maxChars(100_000))),
	sortOrder: v.pipe(v.string(), minChars(1), maxChars(64)),
	/**
	 * Whoever filed it, to tell of the decision on it, if they left an address; with the
	 * workspace's id, which the gateway checked in D1, for the email to name it.
	 */
	requester: v.optional(
		v.nullable(
			v.object({
				workspaceId: v.pipe(v.string(), minChars(1), maxChars(64)),
				email: v.pipe(email(), maxChars(254)),
			}),
		),
		null,
	),
	/** For email, which mail it is, so one delivered again files nothing more. */
	deliveryId: v.optional(v.nullable(emailDeliveryId), null),
	/** Server-side intake channels set this for respondent feedback that outbound webhooks must not copy. */
	outboundExcluded: v.optional(v.boolean()),
});
export type IntakeRequest = v.InferOutput<typeof intakeRequest>;

export interface IntakeTarget {
	teamId: string;
	teamName: string;
}

/** The team a key resolves to, with the row's stored key as read, so the write can tell the row unchanged since. */
export interface IntakeResolution extends IntakeTarget {
	storedKey: string;
	/** SHA-256 of the presented key: what proves the row still answers the same key, however
	 * its stored representation changed since the read. */
	digest: string;
}

/** SHA-256 of an intake key in hex, so a presented key finds its team on the index. */
export async function intakeKeyDigest(plaintext: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(plaintext));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The team a channel's key reaches, with what its row stored when it was read, or null for a
 * key no team has, as when it is off. The lookup is one indexed equality on the key's digest,
 * however many teams the workspace holds: the keys are random enough that the digest tells
 * nothing, and the row's envelope never opens on a request's path. Rows not yet backfilled — a
 * legacy plaintext row stores no digest — fall back to the exact-key equality their unique
 * index answers just as directly. Reads only.
 */
export async function findIntake(
	db: Db,
	via: IntakeChannel,
	key: string,
): Promise<IntakeResolution | null> {
	const channel = CHANNELS[via];
	if (!channel.key.test(key)) return null;
	const digest = await intakeKeyDigest(key);
	const team =
		db.select().from(schema.teams).where(eq(channel.hashColumn, digest)).get() ??
		db
			.select()
			.from(schema.teams)
			.where(and(eq(channel.column, key), isNull(channel.hashColumn)))
			.get();
	if (!team) return null;
	const storedKey = channel.stored(team);
	if (storedKey === null) return null;
	return { teamId: team.id, teamName: team.name, storedKey, digest };
}

/**
 * Files a request into the intake of the team whose channel it came through, in the team's first
 * status. The channel is its creator, as nobody it came from need be a member. It mentions nobody,
 * so a stranger's text cannot bring people to it: only those who follow the team's intake hear of
 * it, as webhooks do of any new issue. Null when the channel is off. Runs in one transaction.
 */
export function fileRequest(
	db: Db,
	request: IntakeRequest,
	resolution: IntakeResolution,
	now: number,
): { result: WriteResult; issueId: string } | null {
	const target = resolution;
	const team = db.select().from(schema.teams).where(eq(schema.teams.id, target.teamId)).get();
	if (!team) return null;
	// The key resolved beside the transaction, since its digest is asynchronous. The write
	// grants nothing the row does not still answer: a digested row proves the key by the
	// canonical digest, so a backfill that changed only the envelope's representation keeps
	// the request valid, while a key renewed or removed digests differently and files nothing.
	// Only a row not yet digested — legacy plaintext the backfill has not reached — asks the
	// exact equality its unique index answered the read with.
	const channel = CHANNELS[request.via];
	const hash = channel.hash(team);
	if (hash !== null ? hash !== resolution.digest : channel.stored(team) !== resolution.storedKey)
		return null;
	const { actor } = CHANNELS[request.via];
	const changes = new ChangeSet(db, actor.id, now);
	return fileIntakeIssue(db, changes, team, actor, request, now);
}

/**
 * The genuine intake write shared by public channels and server-side feedback admission. The
 * caller has already proven where the request may go; this function never derives routing from
 * submitted text. Null when the team's first status is closed. Runs in its caller's transaction.
 */
export function fileIntakeIssue(
	db: Db,
	changes: ChangeSet,
	team: schema.TeamRow,
	actor: WebhookActor,
	request: Pick<
		IntakeRequest,
		"title" | "description" | "sortOrder" | "requester" | "outboundExcluded"
	>,
	now: number,
): { result: WriteResult; issueId: string } | null {
	// A request is never closed, so a team whose first status closes takes none.
	const status = defaultStatusKey(db, team.id);
	if (isClosedStatus(db, team.id, status)) return null;

	const number = team.issueCounter + 1;
	db.update(schema.teams).set({ issueCounter: number }).where(eq(schema.teams.id, team.id)).run();
	const row: schema.IssueRow = {
		id: crypto.randomUUID(),
		teamId: team.id,
		number,
		title: request.title,
		description: request.description?.trim() ? request.description : null,
		status,
		priority: 0,
		assigneeId: null,
		projectId: null,
		cycleId: null,
		parentId: null,
		startDate: null,
		dueDate: null,
		estimate: null,
		creatorId: actor.id,
		labelIds: [],
		sortOrder: request.sortOrder,
		version: changes.nextVersion,
		fieldStamps: {},
		createdAt: now,
		updatedAt: now,
		archivedAt: null,
		intake: true,
		deletedAt: null,
	};
	db.insert(schema.issues).values(row).run();
	if (request.outboundExcluded) {
		db.insert(schema.outboundExcludedIssues).values({ issueId: row.id }).run();
	}
	if (request.requester) recordRequester(db, row.id, request.requester, now);
	indexIssue(db, row.id);
	changes.put("issue", toReplicaIssue(row, isOutboundExcluded(db, row.id)));
	changes.events.push({ type: "issue.created", issue: row });

	const wake = notifyOfRequest(db, changes, actor.id, row);
	const result = changes.result();
	const queued = queueDeliveries(db, actor, changes.events, result.version, now);
	return { result: { ...result, queued, wake }, issueId: row.id };
}

/**
 * One page of the intake-key backfill: legacy plaintext rows gain their digest and, where the
 * deployment seals, a sealed envelope; envelopes under a rotated-out key are resealed. Reads
 * span awaits, so each write is conditional on exactly the row that was read — a team turned or
 * renewed meanwhile keeps its newer row, and the next pass covers it. Rows no key of this
 * deployment opens are left to the bounded retry a finished pass earns, never logged with what
 * they hold. The page binds before the key filter: at most `limit` rows of the table are read
 * however sparse the keyed ones are.
 */
export async function maintainIntakeKeys(
	db: Db,
	sealer: WebhookSealer | null,
	transact: <T>(fn: () => T) => T = (fn) => fn(),
	cursor = 0,
	limit = 100,
): Promise<{ cursor: number; more: boolean }> {
	const rows = db
		.select({
			id: schema.teams.id,
			intakeFormKey: schema.teams.intakeFormKey,
			intakeFormKeyHash: schema.teams.intakeFormKeyHash,
			intakeEmailKey: schema.teams.intakeEmailKey,
			intakeEmailKeyHash: schema.teams.intakeEmailKeyHash,
			rowid: sql<number>`rowid`,
		})
		.from(schema.teams)
		.where(sql`rowid > ${cursor}`)
		.orderBy(sql`rowid`)
		.limit(limit)
		.all();
	if (!rows.length) return { cursor: 0, more: false };

	type Row = {
		id: string;
		column: "intakeFormKey" | "intakeEmailKey";
		hashColumn: "intakeFormKeyHash" | "intakeEmailKeyHash";
		stored: string;
		digest: string;
		oldKey: string;
		oldHash: string | null;
	};
	const updates: Row[] = [];
	const upToDate = (stored: string, hash: string | null): boolean =>
		hash !== null &&
		(sealer
			? isSealedSecret(stored) && sealedKeyId(stored) === sealer.currentId
			: !isSealedSecret(stored));
	for (const row of rows) {
		for (const [column, hashColumn] of [
			["intakeFormKey", "intakeFormKeyHash"],
			["intakeEmailKey", "intakeEmailKeyHash"],
		] as const) {
			const stored = row[column];
			if (stored === null) continue;
			const hash = row[hashColumn];
			if (upToDate(stored, hash)) continue;
			let plaintext: string;
			if (isSealedSecret(stored)) {
				if (!sealer) continue;
				try {
					plaintext = await sealer.open(stored);
				} catch {
					// A bad row must not keep the workspace asleep; the next pass retries it.
					continue;
				}
			} else {
				plaintext = stored;
			}
			const digest = await intakeKeyDigest(plaintext);
			let next = stored;
			if (sealer && (!isSealedSecret(stored) || sealedKeyId(stored) !== sealer.currentId)) {
				next = await sealer.seal(plaintext);
			}
			if (next === stored && hash === digest) continue;
			updates.push({
				id: row.id,
				column,
				hashColumn,
				stored: next,
				digest,
				oldKey: stored,
				oldHash: hash,
			});
		}
	}
	transact(() => {
		for (const row of updates) {
			db.update(schema.teams)
				.set({ [row.column]: row.stored, [row.hashColumn]: row.digest })
				.where(
					and(
						eq(schema.teams.id, row.id),
						eq(schema.teams[row.column], row.oldKey),
						row.oldHash === null
							? isNull(schema.teams[row.hashColumn])
							: eq(schema.teams[row.hashColumn], row.oldHash),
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
