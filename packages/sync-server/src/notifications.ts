import {
	DEFAULT_NOTIFICATIONS,
	EMAIL_INTERVAL_MS,
	GITHUB_ACTOR_ID,
	type InboxEvent,
	isAgentRole,
	mentionsAsText,
	NOTIFICATION_KINDS,
	type NotificationSettings,
	type NotificationSettingsPatch,
	SYSTEM_ACTOR_ID,
	statusId,
} from "@gateweave/track-protocol";
import { and, asc, eq, isNotNull, lte, min, or } from "drizzle-orm";
import * as schema from "./db/schema";
import type { Db } from "./state";
import { isClosedStatus } from "./statuses";
import { readLink, type WorkspaceLink } from "./webhooks";

/**
 * Members' notification settings, and the emails of inbox news they leave unread. News a member
 * wants by email marks its inbox item with when to send it (see `inbox.ts`); reading, archiving or
 * snoozing the item unmarks it. The alarm takes the marked items that are due, a member at a time,
 * and hands each member's to the object's `sendInboxDigest`, which the app implements. Items are
 * unmarked as they are taken, so a digest goes out at most once.
 *
 * The same news is pushed to the member's devices as it happens: marked to push now, it goes to
 * the object's `sendPush`, which the app implements for the devices that asked for it, once.
 */

/** Unread news on one issue, as an email tells it. */
export interface DigestItem {
	issue: { key: string; title: string };
	/** The newest event, as the inbox shows it. */
	event: InboxEvent;
	/**
	 * Who caused it, by name: a member, GitHub, Track for a reminder, or "Someone" for a member who
	 * has left.
	 */
	actor: string;
	actorIsAgent: boolean;
	unread: number;
	updatedAt: number;
	/**
	 * The text of the comment, or of the one that mentions them, while it is there. Mentions in it
	 * read `@Name`, with the member's current name.
	 */
	comment: string | null;
	/** What the issue's team calls the status a status event moved it to. */
	statusName: string | null;
}

/** One member's news from one workspace, newest first, to email them. */
export interface InboxDigest {
	workspace: WorkspaceLink;
	member: { id: string; name: string; email: string };
	items: DigestItem[];
}

/** One member's news from one workspace, newest first, to push to their devices. */
export interface PushNotice {
	workspace: WorkspaceLink;
	member: { id: string };
	items: DigestItem[];
}

/** A member's settings, with the defaults for the kinds they never changed. */
export function readSettings(db: Db, memberId: string): NotificationSettings {
	const row = findSettings(db, memberId);
	return { ...DEFAULT_NOTIFICATIONS, ...row?.levels };
}

/**
 * Changes a member's settings. Email and pushes waiting for a kind of news that no longer reaches
 * email are dropped, and all of them when no kind does.
 */
export function updateSettings(
	db: Db,
	memberId: string,
	patch: NotificationSettingsPatch,
	now: number,
): NotificationSettings {
	const row = findSettings(db, memberId);
	const levels = { ...row?.levels, ...patch };
	db.insert(schema.notificationSettings)
		.values({ memberId, levels, emailedAt: row?.emailedAt ?? null, updatedAt: now })
		.onConflictDoUpdate({
			target: schema.notificationSettings.memberId,
			set: { levels, updatedAt: now },
		})
		.run();
	const before = { ...DEFAULT_NOTIFICATIONS, ...row?.levels };
	const settings = { ...DEFAULT_NOTIFICATIONS, ...levels };
	dropWaiting(db, memberId, before, settings);
	return settings;
}

function dropWaiting(
	db: Db,
	memberId: string,
	before: NotificationSettings,
	settings: NotificationSettings,
): void {
	const none = !NOTIFICATION_KINDS.some((kind) => settings[kind] === "email");
	const waiting = db
		.select()
		.from(schema.inboxItems)
		.where(
			and(
				eq(schema.inboxItems.memberId, memberId),
				or(isNotNull(schema.inboxItems.emailAt), isNotNull(schema.inboxItems.pushAt)),
			),
		)
		.all();
	for (const { id, event } of waiting) {
		// News for the inbox alone may sit on an item whose email was set by earlier news, so only a
		// kind this change turned away from email takes its item's email with it.
		const turnedAway = before[event.type] === "email" && settings[event.type] !== "email";
		if (!none && !turnedAway) continue;
		db.update(schema.inboxItems)
			.set({ emailAt: null, pushAt: null })
			.where(eq(schema.inboxItems.id, id))
			.run();
	}
}

/** Turns email off for a member: what went to email goes to the inbox alone. */
export function unsubscribe(db: Db, memberId: string, now: number): void {
	const settings = readSettings(db, memberId);
	const patch: NotificationSettingsPatch = {};
	for (const kind of NOTIFICATION_KINDS) if (settings[kind] === "email") patch[kind] = "inbox";
	updateSettings(db, memberId, patch, now);
}

/** When the alarm should next look for digests to send, if any email is waiting. */
export function nextDigestAt(db: Db): number | null {
	const waiting = db
		.select({ memberId: schema.inboxItems.memberId, at: min(schema.inboxItems.emailAt) })
		.from(schema.inboxItems)
		.where(isNotNull(schema.inboxItems.emailAt))
		.groupBy(schema.inboxItems.memberId)
		.all();
	let next: number | null = null;
	for (const { memberId, at } of waiting) {
		if (at === null) continue;
		const due = Math.max(at, notBefore(db, memberId));
		next = next === null ? due : Math.min(next, due);
	}
	return next;
}

/** When the alarm should next look for news to push, if any is waiting. */
export function nextPushAt(db: Db): number | null {
	return (
		db
			.select({ at: min(schema.inboxItems.pushAt) })
			.from(schema.inboxItems)
			.get()?.at ?? null
	);
}

/**
 * Takes the news that is to be pushed, a member at a time. Items are unmarked as they are taken,
 * so news is pushed at most once. Without a link to the workspace a notification could open
 * nothing, so it is dropped, as for email.
 */
export function takeDuePushes(db: Db, now: number): PushNotice[] {
	const due = db.select().from(schema.inboxItems).where(lte(schema.inboxItems.pushAt, now)).all();
	if (due.length === 0) return [];
	db.update(schema.inboxItems)
		.set({ pushAt: null })
		.where(lte(schema.inboxItems.pushAt, now))
		.run();
	const workspace = readLink(db);
	if (!workspace) return [];
	const byMember = new Map<string, schema.InboxItemRow[]>();
	for (const item of due) {
		byMember.set(item.memberId, [...(byMember.get(item.memberId) ?? []), item]);
	}
	const notices: PushNotice[] = [];
	for (const [memberId, items] of byMember) {
		const member = db
			.select()
			.from(schema.members)
			.where(eq(schema.members.userId, memberId))
			.get();
		if (!member || member.removedAt !== null || member.role === "agent") continue;
		const described = items
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.flatMap((item) => describe(db, item) ?? []);
		if (described.length > 0)
			notices.push({ workspace, member: { id: memberId }, items: described });
	}
	return notices;
}

/**
 * Takes the digests that are due: each member's marked items whose time has come, unless the
 * member was emailed from this workspace within {@link EMAIL_INTERVAL_MS}. Their items wait.
 * Without a link to the workspace, which the sync gateway records, the email could link nowhere,
 * so due items are dropped instead.
 */
export function takeDueDigests(db: Db, now: number): InboxDigest[] {
	const due = db
		.select()
		.from(schema.inboxItems)
		.where(lte(schema.inboxItems.emailAt, now))
		.orderBy(asc(schema.inboxItems.memberId))
		.all();
	if (due.length === 0) return [];
	const workspace = readLink(db);
	const byMember = new Map<string, schema.InboxItemRow[]>();
	for (const item of due) {
		if (workspace && notBefore(db, item.memberId) > now) continue;
		byMember.set(item.memberId, [...(byMember.get(item.memberId) ?? []), item]);
	}

	const digests: InboxDigest[] = [];
	for (const [memberId, items] of byMember) {
		db.update(schema.inboxItems)
			.set({ emailAt: null })
			.where(and(eq(schema.inboxItems.memberId, memberId), lte(schema.inboxItems.emailAt, now)))
			.run();
		const member = db
			.select()
			.from(schema.members)
			.where(eq(schema.members.userId, memberId))
			.get();
		if (!workspace || !member || member.removedAt !== null || member.role === "agent") continue;
		// An item keeps the time it was marked for email as later news joins it. Once the member is
		// unassigned, the assignment that marked it is no longer so; only those who want that kind by
		// email still hear of it.
		const levels = readSettings(db, memberId);
		const described = items
			.filter((item) => item.event.type !== "unassigned" || levels.unassigned === "email")
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.flatMap((item) => describe(db, item) ?? []);
		if (described.length === 0) continue;
		db.insert(schema.notificationSettings)
			.values({ memberId, levels: {}, emailedAt: now, updatedAt: now })
			.onConflictDoUpdate({
				target: schema.notificationSettings.memberId,
				set: { emailedAt: now },
			})
			.run();
		digests.push({
			workspace,
			member: { id: member.userId, name: member.name, email: member.email },
			items: described,
		});
	}
	return digests;
}

function describe(db: Db, item: schema.InboxItemRow): DigestItem | undefined {
	const issue = db
		.select({
			title: schema.issues.title,
			number: schema.issues.number,
			teamId: schema.issues.teamId,
			team: schema.teams.key,
			status: schema.issues.status,
			assigneeId: schema.issues.assigneeId,
			deletedAt: schema.issues.deletedAt,
		})
		.from(schema.issues)
		.innerJoin(schema.teams, eq(schema.teams.id, schema.issues.teamId))
		.where(eq(schema.issues.id, item.issueId))
		.get();
	if (!issue || issue.deletedAt !== null) return undefined;
	// A member's own change writes them no news, so what waits may no longer be so.
	const type = item.event.type;
	if ((type === "assigned" || type === "due") && issue.assigneeId !== item.memberId) {
		return undefined;
	}
	if (type === "due" && isClosedStatus(db, issue.teamId, issue.status)) return undefined;
	// A proposal somebody already accepted or dismissed asks nothing any more.
	if (item.event.type === "proposal") {
		const proposal = db
			.select({ status: schema.proposals.status })
			.from(schema.proposals)
			.where(eq(schema.proposals.id, item.event.proposalId))
			.get();
		if (proposal?.status !== "open") return undefined;
	}
	let comment: string | null = null;
	const commentId = "commentId" in item.event ? item.event.commentId : null;
	if (commentId !== null) {
		const row = db
			.select({ body: schema.comments.body, deletedAt: schema.comments.deletedAt })
			.from(schema.comments)
			.where(eq(schema.comments.id, commentId))
			.get();
		// News of a comment that has since been deleted is news of nothing.
		if (!row || row.deletedAt !== null) return undefined;
		comment = mentionsAsText(row.body, (id) => memberName(db, id));
	}
	// A removed status keeps its row, so the name is there even after an admin removed it.
	const status =
		item.event.type === "status"
			? db
					.select({ name: schema.statuses.name })
					.from(schema.statuses)
					.where(eq(schema.statuses.id, statusId(issue.teamId, item.event.to)))
					.get()
			: undefined;
	const actor = memberIdentity(db, item.actorId);
	return {
		issue: { key: `${issue.team}-${issue.number}`, title: issue.title },
		event: item.event,
		actor: actorName(item.actorId, actor?.name),
		actorIsAgent: actor !== undefined && isAgentRole(actor.role),
		unread: item.unread,
		updatedAt: item.updatedAt,
		comment,
		statusName: status?.name ?? null,
	};
}

function actorName(actorId: string, name: string | undefined): string {
	if (actorId === GITHUB_ACTOR_ID) return "GitHub";
	if (actorId === SYSTEM_ACTOR_ID) return "Track";
	return name ?? "Someone";
}

export function memberName(db: Db, memberId: string, includeRemoved = true): string | undefined {
	const member = memberIdentity(db, memberId);
	return member && (includeRemoved || member.removedAt === null) ? member.name : undefined;
}

function memberIdentity(db: Db, memberId: string) {
	return db
		.select({
			name: schema.members.name,
			role: schema.members.role,
			removedAt: schema.members.removedAt,
		})
		.from(schema.members)
		.where(eq(schema.members.userId, memberId))
		.get();
}

/** The earliest a member may be emailed again from this workspace. */
function notBefore(db: Db, memberId: string): number {
	const emailedAt = findSettings(db, memberId)?.emailedAt;
	return emailedAt === null || emailedAt === undefined ? 0 : emailedAt + EMAIL_INTERVAL_MS;
}

function findSettings(db: Db, memberId: string) {
	return db
		.select()
		.from(schema.notificationSettings)
		.where(eq(schema.notificationSettings.memberId, memberId))
		.get();
}
