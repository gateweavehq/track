import {
	type Activity,
	type Comment,
	type Cycle,
	type InboxItem,
	type Issue,
	type IssueRelation,
	type IssueTemplate,
	type Label,
	type Member,
	type Project,
	type ProjectUpdate,
	type Proposal,
	type PullRequest,
	type Rule,
	type RuleLog,
	type SavedView,
	type Signal,
	type Snapshot,
	type Source,
	type Subscription,
	type Team,
	toSyncedIssue,
	type WorkflowStatus,
} from "@gateweave/track-protocol";
import { and, asc, eq, getTableColumns, type InferSelectModel, isNull, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import * as schema from "./db/schema";
import { forgetMember } from "./inbox";
import { ChangeSet, currentVersion, type WriteResult } from "./log";

export type Db = DrizzleSqliteDODatabase<typeof schema>;

/** A verified workspace member, as supplied by the app worker, which owns membership. */
export type MemberProfile = Omit<Member, "removedAt" | "proposes">;

export const toSource = ({
	removing: _,
	usage: _usage,
	callTimes: _calls,
	lastRefusedAt: _refused,
	...source
}: schema.SourceRow): Source => source;
export const toSignal = ({
	lastSentAt: _,
	clearedAt: _cleared,
	agentReopens: _attempts,
	assignStamp: _stamp,
	...signal
}: schema.SignalRow): Signal => signal;

/**
 * The replicated shape of a team row: its intake keys stay on the server, where the public
 * form and email routing look them up. Replicas carry only whether each way in is on; an admin
 * reads the shareable secret from the server when they need it.
 */
export const toTeam = ({
	issueCounter: _,
	intakeFormKey,
	intakeEmailKey,
	intakeFormKeyHash: _formHash,
	intakeEmailKeyHash: _emailHash,
	...team
}: schema.TeamRow): Team => ({
	...team,
	intakeForm: intakeFormKey !== null,
	intakeEmail: intakeEmailKey !== null,
});

export const toStatus = (row: schema.StatusRow): WorkflowStatus => row;

export const toIssue = (
	{ fieldStamps: _, deletedAt: __, ...issue }: schema.IssueRow,
	outboundExcluded: boolean,
): Issue => ({ ...issue, outboundExcluded });

/**
 * Whether the server's durable protection marker holds the issue: respondent feedback whose
 * contents outbound copies must not carry. The marker table is the one authority; it is written
 * with the issue at birth and never changed, so the answer cannot drift from the issue's birth.
 */
export function isOutboundExcluded(db: Db, issueId: string): boolean {
	return (
		db
			.select({ issueId: schema.outboundExcludedIssues.issueId })
			.from(schema.outboundExcludedIssues)
			.where(eq(schema.outboundExcludedIssues.issueId, issueId))
			.get() !== undefined
	);
}

/** The ids of every protected issue in the workspace, for a read that converts many rows. */
export function outboundExcludedIds(db: Db): Set<string> {
	return new Set(
		db
			.select({ issueId: schema.outboundExcludedIssues.issueId })
			.from(schema.outboundExcludedIssues)
			.all()
			.map((row) => row.issueId),
	);
}

export function toReplicaIssue(row: schema.IssueRow, outboundExcluded = false): Issue {
	const issue = toIssue(row, outboundExcluded);
	const priority = row.fieldStamps.priority?.version;
	const estimate = row.fieldStamps.estimate?.version;
	const title = row.fieldStamps.title?.version;
	if (
		issue.archivedAt !== null ||
		(priority === undefined && estimate === undefined && title === undefined)
	)
		return issue;
	return {
		...issue,
		undoFieldVersions: {
			...(priority !== undefined && { priority }),
			...(estimate !== undefined && { estimate }),
			...(title !== undefined && { title }),
		},
	};
}

export const toLabel = ({ deletedAt: _, ...label }: schema.LabelRow): Label => label;

export const toProject = ({ deletedAt: _, ...project }: schema.ProjectRow): Project => project;

export const toProjectUpdate = ({
	deletedAt: _,
	...update
}: schema.ProjectUpdateRow): ProjectUpdate => update;

export const toCycle = (cycle: schema.CycleRow): Cycle => cycle;

export const toComment = ({
	deletedAt: _,
	idempotencyFingerprint: _fingerprint,
	routing,
	via,
	closedAt,
	...comment
}: schema.CommentRow): Comment => ({
	...comment,
	...(via && { via }),
	...(via === "mcp" &&
		routing && {
			routingState: {
				type: routing.type,
				waiting_on: routing.waiting_on,
				open: routing.requires_reply && closedAt === null,
			},
		}),
});

export function toActivity({ undo, ...activity }: schema.ActivityRow): Activity {
	if (undo === null) return activity;
	if ("until" in undo) return { ...activity, undoUntil: undo.until };
	return { ...activity, undoOfActivityId: undo.undoOfActivityId };
}

export function toReplicaActivity(row: schema.ActivityRow): Activity {
	const activity = toActivity(row);
	const undo = row.undo;
	if (!undo || !("until" in undo)) return activity;
	return {
		...activity,
		...(undo.version !== undefined && { undoVersion: undo.version }),
		...(undo.group !== undefined && { undoGroup: undo.group }),
	};
}

export const toProposal = ({
	status: _,
	decidedBy: __,
	decidedAt: ___,
	...proposal
}: schema.ProposalRow): Proposal => proposal;

export const toRelation = (relation: schema.RelationRow): IssueRelation => relation;

export const toView = (view: schema.ViewRow): SavedView => view;
export const toTemplate = ({ repeatedOn: _, ...template }: schema.TemplateRow): IssueTemplate =>
	template;

export const toPullRequest = (pullRequest: schema.PullRequestRow): PullRequest => pullRequest;

/** A rule as clients see it: when it fired lately is the server's alone, for the brake. */
export const toRule = ({ fireTimes: _, ...rule }: schema.RuleRow): Rule => rule;

export const toRuleLog = (log: schema.RuleLogRow): RuleLog => log;

export const toMember = ({ userId, ...member }: schema.MemberRow): Member => ({
	id: userId,
	...member,
});

export const toSubscription = (subscription: schema.SubscriptionRow): Subscription => subscription;

export const toInboxItem = ({ emailAt: _, pushAt: __, ...item }: schema.InboxItemRow): InboxItem =>
	item;

/**
 * The workspace as `memberId` sees it: everything, with their own subscriptions and inbox. Those
 * of deleted issues are removed with them. Archived issues are slim, without their comments,
 * history, proposals and pull requests.
 */
export const SNAPSHOT_MEMORY_BYTES = 1024 * 1024;
export const SNAPSHOT_CHUNK_BYTES = 64 * 1024;
export const SNAPSHOT_IDLE_MS = 45_000;
const SNAPSHOT_MAX_SPOOLED = 8;
const METADATA_RENEW_MS = SNAPSHOT_IDLE_MS / 2;
const META_PREFIX = "snapshot.meta.";
const CHUNK_PREFIX = "snapshot.chunk.";

type SnapshotSections = {
	[Section in Exclude<keyof Snapshot, "version">]: Iterable<Snapshot[Section][number]>;
};

function snapshotSections(
	storage: DurableObjectStorage,
	db: Db,
	memberId: string,
): SnapshotSections {
	// Read each flat Drizzle selection once in its existing order. Decode the same SQL columns
	// before yielding, so one capture transaction never needs to materialize a whole table.
	function* read<Table extends SQLiteTable, Value>(
		table: Table,
		query: { toSQL(): { sql: string; params: unknown[] } },
		project: (row: InferSelectModel<Table>) => Value,
	): Generator<Value> {
		const fields = Object.entries(getTableColumns(table));
		const { sql: statement, params } = query.toSQL();
		for (const values of storage.sql.exec(statement, ...params).raw()) {
			const row: Record<string, unknown> = {};
			for (const [index, [key, column]] of fields.entries()) {
				const value = values[index];
				row[key] = value === null ? null : column.mapFromDriverValue(value);
			}
			yield project(row as InferSelectModel<Table>);
		}
	}

	const whole = and(isNull(schema.issues.deletedAt), isNull(schema.issues.archivedAt));
	const excluded = outboundExcludedIds(db);
	return {
		sources: read(schema.sources, db.select().from(schema.sources), toSource),
		signals: read(schema.signals, db.select().from(schema.signals), toSignal),
		teams: read(schema.teams, db.select().from(schema.teams), toTeam),
		statuses: read(schema.statuses, db.select().from(schema.statuses), toStatus),
		issues: read(
			schema.issues,
			db.select().from(schema.issues).where(isNull(schema.issues.deletedAt)),
			(row) => toSyncedIssue(toReplicaIssue(row, excluded.has(row.id))),
		),
		labels: read(
			schema.labels,
			db.select().from(schema.labels).where(isNull(schema.labels.deletedAt)),
			toLabel,
		),
		projects: read(
			schema.projects,
			db
				.select()
				.from(schema.projects)
				.where(isNull(schema.projects.deletedAt))
				.orderBy(asc(schema.projects.createdAt), asc(schema.projects.id)),
			toProject,
		),
		projectUpdates: read(
			schema.projectUpdates,
			db
				.select()
				.from(schema.projectUpdates)
				.where(isNull(schema.projectUpdates.deletedAt))
				.orderBy(asc(schema.projectUpdates.createdAt), asc(schema.projectUpdates.id)),
			toProjectUpdate,
		),
		cycles: read(
			schema.cycles,
			db.select().from(schema.cycles).orderBy(asc(schema.cycles.teamId), asc(schema.cycles.number)),
			toCycle,
		),
		comments: read(
			schema.comments,
			db
				.select(getTableColumns(schema.comments))
				.from(schema.comments)
				.innerJoin(schema.issues, eq(schema.issues.id, schema.comments.issueId))
				.where(and(isNull(schema.comments.deletedAt), whole))
				.orderBy(asc(schema.comments.createdAt), asc(schema.comments.id)),
			toComment,
		),
		activities: read(
			schema.activities,
			db
				.select(getTableColumns(schema.activities))
				.from(schema.activities)
				.innerJoin(schema.issues, eq(schema.issues.id, schema.activities.issueId))
				.where(whole)
				.orderBy(sql`${schema.activities}.rowid`),
			toReplicaActivity,
		),
		proposals: read(
			schema.proposals,
			db
				.select(getTableColumns(schema.proposals))
				.from(schema.proposals)
				.innerJoin(schema.issues, eq(schema.issues.id, schema.proposals.issueId))
				.where(and(eq(schema.proposals.status, "open"), whole))
				.orderBy(asc(schema.proposals.createdAt), asc(schema.proposals.id)),
			toProposal,
		),
		relations: read(
			schema.relations,
			db
				.select()
				.from(schema.relations)
				.orderBy(asc(schema.relations.createdAt), asc(schema.relations.id)),
			toRelation,
		),
		views: read(
			schema.views,
			db.select().from(schema.views).orderBy(asc(schema.views.createdAt), asc(schema.views.id)),
			toView,
		),
		templates: read(
			schema.templates,
			db
				.select()
				.from(schema.templates)
				.orderBy(asc(schema.templates.createdAt), asc(schema.templates.id)),
			toTemplate,
		),
		members: read(schema.members, db.select().from(schema.members), toMember),
		subscriptions: read(
			schema.subscriptions,
			db.select().from(schema.subscriptions).where(eq(schema.subscriptions.memberId, memberId)),
			toSubscription,
		),
		inbox: read(
			schema.inboxItems,
			db.select().from(schema.inboxItems).where(eq(schema.inboxItems.memberId, memberId)),
			toInboxItem,
		),
		pullRequests: read(
			schema.pullRequests,
			db
				.select()
				.from(schema.pullRequests)
				.where(sql`exists (select 1 from json_each(${schema.pullRequests.issueIds}) as linked
					inner join ${schema.issues} on ${schema.issues.id} = linked.value
					where ${schema.issues.deletedAt} is null and ${schema.issues.archivedAt} is null)`)
				.orderBy(asc(schema.pullRequests.createdAt), asc(schema.pullRequests.id)),
			toPullRequest,
		),
		rules: read(
			schema.rules,
			db.select().from(schema.rules).orderBy(asc(schema.rules.createdAt), asc(schema.rules.id)),
			toRule,
		),
		ruleLogs: read(
			schema.ruleLogs,
			db.select().from(schema.ruleLogs).orderBy(asc(schema.ruleLogs.at), asc(schema.ruleLogs.id)),
			toRuleLog,
		),
	};
}

/** Whole state for internal callers that need a structured value. */
export function readSnapshot(storage: DurableObjectStorage, db: Db, memberId: string): Snapshot {
	const version = currentVersion(db);
	const sections = Object.fromEntries(
		Object.entries(snapshotSections(storage, db, memberId)).map(([key, rows]) => [key, [...rows]]),
	) as Omit<Snapshot, "version">;
	return { version, ...sections };
}

type CaptureMeta = { memberId: string; until: number; chunks: number; bytes: number };
function captureKey(id: string, index: number): string {
	return `${CHUNK_PREFIX}${id}.${index}`;
}
function metaKey(id: string): string {
	return `${META_PREFIX}${id}`;
}
function captureMetadata(storage: DurableObjectStorage) {
	return storage.kv.list<CaptureMeta>({ prefix: META_PREFIX, limit: SNAPSHOT_MAX_SPOOLED });
}
export function snapshotCaptureStats(storage: DurableObjectStorage): {
	count: number;
	bytes: number;
} {
	let count = 0;
	let bytes = 0;
	for (const [, meta] of captureMetadata(storage)) {
		count++;
		bytes += meta.bytes;
	}
	return { count, bytes };
}

/** The alarm reclaims captures whose stream was lost with an object or gateway crash. */
export function pruneSnapshotCaptures(storage: DurableObjectStorage, now: number): void {
	for (const [key, meta] of captureMetadata(storage)) {
		if (meta.until > now) continue;
		const id = key.slice(META_PREFIX.length);
		for (let i = 0; i < meta.chunks; i++) storage.kv.delete(captureKey(id, i));
		storage.kv.delete(key);
	}
}

/** When the next spooled capture runs out, without reclaiming any. */
export function nextSnapshotExpiry(storage: DurableObjectStorage): number | null {
	let next: number | null = null;
	for (const [, meta] of captureMetadata(storage)) next = Math.min(next ?? meta.until, meta.until);
	return next;
}

export class SnapshotCapacityError extends Error {}

/** The encoded body is fixed before the first pull. Each stored value stays below 64 KiB. */
export function readSnapshotResponse(
	storage: DurableObjectStorage,
	db: Db,
	memberId: string,
	canRead: () => boolean,
	onDone: () => void,
	chunkBytes = SNAPSHOT_CHUNK_BYTES,
	memoryBytes = SNAPSHOT_MEMORY_BYTES,
) {
	const id = crypto.randomUUID();
	let until = Date.now() + SNAPSHOT_IDLE_MS;
	let persistedUntil = until + METADATA_RENEW_MS;
	const encoder = new TextEncoder();
	const threshold = Number.isFinite(memoryBytes)
		? Math.max(1, Math.min(SNAPSHOT_MEMORY_BYTES, Math.floor(memoryBytes)))
		: SNAPSHOT_MEMORY_BYTES;
	const chunkSize = Number.isFinite(chunkBytes)
		? Math.max(1, Math.min(SNAPSHOT_CHUNK_BYTES, Math.floor(chunkBytes)))
		: SNAPSHOT_CHUNK_BYTES;
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let pending = new Uint8Array(chunkSize);
	let filled = 0;
	let bytes = 0;
	let stored = 0;
	let spilled = false;
	const saveMetadata = () =>
		storage.kv.put(metaKey(id), {
			memberId,
			until: persistedUntil,
			chunks: stored,
			bytes,
		} satisfies CaptureMeta);
	const flush = (chunk: Uint8Array<ArrayBuffer>) => {
		if (!spilled && bytes > threshold) {
			const captures = [...captureMetadata(storage)];
			if (
				captures.length >= SNAPSHOT_MAX_SPOOLED ||
				captures.some(([, capture]) => capture.memberId === memberId)
			) {
				throw new SnapshotCapacityError();
			}
			spilled = true;
			for (const old of chunks.splice(0)) storage.kv.put(captureKey(id, stored++), old);
		}
		if (spilled) storage.kv.put(captureKey(id, stored++), chunk);
		else chunks.push(chunk);
	};
	const append = (value: string) => {
		const encoded = encoder.encode(value);
		bytes += encoded.byteLength;
		let offset = 0;
		while (offset < encoded.byteLength) {
			const take = Math.min(chunkSize - filled, encoded.byteLength - offset);
			pending.set(encoded.subarray(offset, offset + take), filled);
			filled += take;
			offset += take;
			if (filled === chunkSize) {
				flush(pending);
				pending = new Uint8Array(chunkSize);
				filled = 0;
			}
		}
	};
	try {
		storage.transactionSync(() => {
			const version = currentVersion(db);
			append(`{"version":${version}`);
			for (const [key, rows] of Object.entries(snapshotSections(storage, db, memberId))) {
				append(`,"${key}":[`);
				let separator = "";
				for (const row of rows) {
					append(`${separator}${JSON.stringify(row)}`);
					separator = ",";
				}
				append("]");
			}
			append("}");
			if (filled) flush(pending.slice(0, filled));
			if (spilled) saveMetadata();
		});
	} catch (error) {
		onDone();
		throw error;
	}
	let index = 0;
	let done = false;
	let source: ReadableByteStreamController | undefined;
	const cleanup = () => {
		if (done) return;
		done = true;
		try {
			if (spilled)
				storage.transactionSync(() => {
					for (let i = 0; i < stored; i++) storage.kv.delete(captureKey(id, i));
					storage.kv.delete(metaKey(id));
				});
		} finally {
			chunks.length = 0;
			onDone();
		}
	};
	const abort = (message: string) => {
		try {
			cleanup();
		} finally {
			source?.error(new Error(message));
		}
	};
	const body = new ReadableStream(
		{
			type: "bytes",
			start(controller) {
				source = controller;
			},
			pull(controller) {
				if (done) return;
				const now = Date.now();
				if (now >= until) {
					abort("Snapshot capture expired; retry");
					return;
				}
				if (!canRead()) {
					abort("Workspace access revoked");
					return;
				}
				if (index === (spilled ? stored : chunks.length)) {
					cleanup();
					controller.close();
					return;
				}
				const chunk = spilled
					? storage.kv.get<Uint8Array<ArrayBuffer>>(captureKey(id, index++))
					: chunks[index++];
				if (!chunk) {
					abort("Snapshot capture expired; retry");
					return;
				}
				until = now + SNAPSHOT_IDLE_MS;
				if (spilled && until >= persistedUntil) {
					persistedUntil = until + METADATA_RENEW_MS;
					saveMetadata();
				}
				controller.enqueue(chunk);
			},
			cancel() {
				cleanup();
			},
		},
		{ highWaterMark: 0 },
	);
	return {
		response: new Response(body, {
			headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
		}),
		get until() {
			return until;
		},
		abort,
	};
}

export function activeMember(db: Db, userId: string): schema.MemberRow | undefined {
	return db
		.select()
		.from(schema.members)
		.where(and(eq(schema.members.userId, userId), isNull(schema.members.removedAt)))
		.get();
}

/** Whether this is what `forgetPerson` left. Accounts always have an address, and no two share one. */
export function isForgotten(member: schema.MemberRow): boolean {
	return member.email === "";
}

/**
 * Inserts or refreshes a member, and makes someone who was removed a member again. Only a change of
 * membership in D1 may ask for that; a request someone makes goes through `refreshMember`. Emits an
 * op only when something visible changed.
 */
export function upsertMember(db: Db, profile: MemberProfile, now: number): WriteResult {
	const changes = new ChangeSet(db, null, now);
	const existing = db
		.select()
		.from(schema.members)
		.where(eq(schema.members.userId, profile.id))
		.get();
	// A push that left before the account was deleted can land after. Their name stays out of here.
	if (existing && isForgotten(existing)) return changes.result();
	const row: schema.MemberRow = {
		userId: profile.id,
		name: profile.name,
		email: profile.email,
		image: profile.image,
		role: profile.role,
		// Only an agent proposes, so someone who is no longer one proposes nothing.
		proposes: profile.role === "agent" ? (existing?.proposes ?? []) : [],
		removedAt: null,
	};
	if (existing && sameMember(existing, row)) return changes.result();

	db.insert(schema.members)
		.values(row)
		.onConflictDoUpdate({ target: schema.members.userId, set: row })
		.run();
	changes.put("member", toMember(row));
	return changes.result();
}

/**
 * Inserts or refreshes the member a request came with, and leaves someone who was removed as they
 * are: a request checked before the removal can arrive after it.
 */
export function refreshMember(db: Db, profile: MemberProfile, now: number): WriteResult {
	const existing = db
		.select({ removedAt: schema.members.removedAt })
		.from(schema.members)
		.where(eq(schema.members.userId, profile.id))
		.get();
	if (existing && existing.removedAt !== null) return new ChangeSet(db, null, now).result();
	return upsertMember(db, profile, now);
}

/**
 * Marks a member as removed. The row stays so existing references still resolve; their
 * subscriptions and inbox go.
 */
export function removeMember(db: Db, userId: string, now: number): WriteResult {
	const changes = new ChangeSet(db, null, now);
	const row = db
		.update(schema.members)
		.set({ removedAt: now })
		.where(and(eq(schema.members.userId, userId), isNull(schema.members.removedAt)))
		.returning()
		.get();
	if (row) {
		changes.put("member", toMember(row));
		forgetMember(db, changes, userId);
	}
	return changes.result();
}

function sameMember(a: schema.MemberRow, b: schema.MemberRow): boolean {
	return (
		a.name === b.name &&
		a.email === b.email &&
		a.image === b.image &&
		a.role === b.role &&
		a.proposes.join() === b.proposes.join() &&
		a.removedAt === b.removedAt
	);
}
