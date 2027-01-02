import { DurableObject } from "cloudflare:workers";
import {
	type Activity,
	type ArchivedIssues,
	type ArchivedIssuesPage,
	type AuditAction,
	type AuditDetail,
	type AuditPage,
	type AuditTarget,
	archivedIssuesPageRequest,
	archivedIssuesRequest,
	auditPageRequest,
	CHANGE_FAILED_MESSAGE,
	CloseCode,
	type CommentVia,
	claimWorkRunInput,
	clientMessage,
	findWorkRunInput,
	type GitHubConnection,
	gatewayAuditEvent,
	type HelloMessage,
	type InsightIssue,
	type Issue,
	type IssueDetails,
	type IssueRelation,
	isAdminRole,
	issueDetailsRequest,
	MEMBER_ROLES,
	MUTATION_ID_RETENTION_MS,
	type Mutation,
	mutationSchema,
	type NotificationSettings,
	notificationSettingsPatch,
	PING,
	PONG,
	PROTOCOL_VERSION,
	type ProjectUpdate,
	type Proposal,
	type PullRequest,
	type RejectReason,
	type RestoreCounts,
	type RulePreview,
	reconcileWorkRunInput,
	registerWorkRunInput,
	reportWorkRunInput,
	rulePreviewRequest,
	type ServerMessage,
	type Snapshot,
	type Source,
	type SourceRestore,
	STATUS_KEY_PATTERN,
	type Webhook,
	type WebhookInput,
	type WebhookPatch,
	workRunTokenHash,
} from "@gateweave/track-protocol";
import { formatIssues } from "@gateweave/track-protocol/valibot";
import { eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import * as v from "valibot";
import { z } from "zod";
import migrations from "../drizzle/migrations";
import { findArchivedIssues, findArchivedIssuesPage, findIssueDetails } from "./archive";
import {
	findGitHubRow,
	findWebhookRow,
	findWebhookRowsOf,
	githubTarget,
	pruneAudit,
	readAuditPage,
	recordAudit,
	webhookChanges,
	webhookTarget,
} from "./audit";
import { nextAutomationsAt, runAutomations } from "./automations";
import { type BackupRow, readForBackup } from "./backup";
import { type ChangePage, changePage } from "./changes";
import { advanceCycles, nextCycleChange } from "./cycles";
import * as schema from "./db/schema";
import { emailDeliveryId, recordDelivery, wasDelivered } from "./email-deliveries";
import { flowsReleaseKey, flowsTarget } from "./flows-contract";
import { findFlowsIssue, readFlowsTimeline, writeFlowsEvent } from "./flows-timeline";
import { forgetPerson } from "./forget";
import {
	applyGitHubDelivery,
	connectGitHubApp,
	createGitHubConnection,
	deleteGitHubConnection,
	githubDelivery,
	githubInstallation,
	listGitHubConnections,
	maintainGitHubSecrets,
	newSecret as newGitHubSecret,
	rotateGitHubSecret,
	verifyGitHubDelivery,
} from "./github";
import {
	fileRequest,
	findIntake,
	type IntakeTarget,
	intakeKeyDigest,
	intakeRequest,
	maintainIntakeKeys,
} from "./intake";
import {
	ChangeSet,
	compact,
	currentVersion,
	oplogFloor,
	opsSince,
	type RetentionPolicy,
	type WriteResult,
} from "./log";
import {
	beginImport,
	checkCopy,
	digestTables,
	endImport,
	forgetSealed,
	freezeEnds,
	freezeForMove,
	MOVING_MESSAGE,
	type MoveCursor,
	type MoveManifest,
	type MoveOut,
	type MovePage,
	type MoveRows,
	mayImport,
	moveStateAtStart,
	readForMove,
	sealForMove,
	type Thawed,
	thaw,
	thawAfterMove,
	writeForMove,
} from "./move";
import { applyMutation, type MutationPreparation, newEmailKey, newFormKey } from "./mutations";
import {
	type InboxDigest,
	nextDigestAt,
	nextPushAt,
	type PushNotice,
	readSettings,
	takeDueDigests,
	takeDuePushes,
	unsubscribe,
	updateSettings,
} from "./notifications";
import {
	getPanel,
	getPanelInput,
	nextPanelDeadline,
	openPanel,
	openPanelInput,
	type PanelView,
	revealDuePanels,
	submitPosition,
	submitPositionInput,
} from "./panels";
import { issueProposals } from "./proposals";
import {
	canReadAttachment,
	type Directory,
	findComments,
	findCommentTeam,
	findInsightSource,
	findIssueById,
	findIssueByKey,
	findIssuePage,
	findIssues,
	findProjectTeams,
	findProjectUpdates,
	findPullRequests,
	findRelations,
	findWaitingRequestByTitle,
	type InsightScope,
	type IssuePage,
	type IssueQuery,
	lastSortOrder,
	MAX_QUERY_LIMIT,
	readDirectory,
} from "./queries";
import { nextRecurringAt, runRecurring } from "./recurring";
import { MutationRejected } from "./rejected";
import { nextReminderAt, remindDue } from "./reminders";
import {
	fileReply,
	findReplyRequest,
	findReplyTarget,
	forgetUnsent,
	hasRequesterNotices,
	keepUnsent,
	maintainReplyKeys,
	type PreparedReplyKey,
	prepareReplyKey,
	type RequesterNotice,
	readRequester,
	readRequesterNotices,
	readUnsent,
	requesterReply,
	writeRequesterNotices,
} from "./requesters";
import { previewRule as evaluateRulePreview } from "./rules";
import {
	feedbackEventFromRaw,
	feedbackProjectionHash,
	nextSignalExpiry,
	processSourceEvent,
	pruneExpiredFeedbackReceipts,
	pruneExpiredSignals,
	type SourceEventResult,
} from "./source-events";
import {
	expireConnectSeals,
	finishConnectedSourceRemoval,
	type KeyRevocation,
	liveConnectSeal,
	manageSource,
	releaseConnectedSource,
	removeConnectedSource,
	restoreGenerationOf,
	restoreSource,
	revokeSourceKey,
	type SourceAdminAction,
	SourceLimit,
} from "./source-management";
import {
	activeMember,
	type Db,
	type MemberProfile,
	nextSnapshotExpiry,
	pruneSnapshotCaptures,
	readSnapshot,
	readSnapshotResponse,
	refreshMember,
	removeMember,
	SNAPSHOT_IDLE_MS,
	SnapshotCapacityError,
	toSource,
	upsertMember,
} from "./state";
import {
	listStatusBoards,
	putStatusBoard,
	removeStatusBoard,
	type StoredBoard,
} from "./status-boards";
import {
	forgetFileStorage,
	releaseFileStorage,
	reserveFileStorage,
	type StorageReservation,
} from "./storage";
import {
	type WaitingPage,
	type WorkspaceWaitingPage,
	waitingPage,
	workspaceWaitingPage,
} from "./waiting";
import {
	isSealedSecret,
	SecretsKeyError,
	type SecretsKeySettings,
	type WebhookSealer,
	webhookSealer,
} from "./webhook-secrets";
import {
	createWebhook,
	deleteWebhook,
	deliverDue,
	listWebhooks,
	maintainWebhookSecrets,
	newWebhookSecret,
	nextDeliveryAt,
	pruneDeliveries,
	queueTest,
	renameLink,
	rotateSecret,
	saveLink,
	type Transact,
	updateWebhook,
	type WebhookList,
	type WorkspaceLink,
	workspaceLink,
} from "./webhooks";
import {
	claimWorkRun,
	findWorkRun,
	reconcileWorkRun,
	registerWorkRun,
	reportWorkRun,
	workRunApproval,
} from "./work-runs";

/**
 * Header carrying the verified member's id on socket requests. The Durable Object is only reachable
 * through the app worker's binding, which sets this after checking the session and membership.
 *
 * Only the id, because Workers Logs records this request's headers for seven days, and a person's name
 * and address have no business there. The gateway hands those over first with `refreshMember`, whose
 * arguments are not logged. A socket can only be opened by `fetch`, so this one request has to stay.
 */
export const MEMBER_HEADER = "x-track-member";

/**
 * Header carrying the workspace's link (its id, slug and the app's origin) on socket requests,
 * which the gateway knows from the request. Emails link to the workspace with it.
 */
export const LINK_HEADER = "x-track-link";

/**
 * Header carrying the session a socket was opened with, its id and when it expires (ms), on socket
 * requests. The gateway checks the session only at the handshake; the object closes the socket
 * when the session ends ({@link WorkspaceDO.endSessions}) or runs out.
 */
export const SESSION_HEADER = "x-track-session";

export const RETENTION: RetentionPolicy = { minOps: 10_000, minAgeMs: MUTATION_ID_RETENTION_MS };
const COMPACTION_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** When compaction is next due. The alarm also sends webhooks, so it runs more often than that. */
const COMPACTION_DUE_KEY = "compaction_due";
const OPS_PAGE_SIZE = 500;

const memberProfile = z.object({
	id: z.string().min(1),
	name: z.string(),
	email: z.string(),
	image: z.string().nullable(),
	role: z.enum(MEMBER_ROLES),
});

const shortId = z.string().min(1).max(64);
const teamIdList = z.array(shortId).max(100).optional();

const socketSession = z.object({
	id: z.string().min(1),
	expiresAt: z.number().int(),
});

/** The session a socket was opened with, as the gateway saw it. */
export type SocketSession = z.infer<typeof socketSession>;

const issueQuery = z.object({
	teamId: shortId.optional(),
	teamIds: z.array(shortId).max(100).optional(),
	statuses: z
		.array(
			z
				.string()
				.regex(
					STATUS_KEY_PATTERN,
					"Lowercase letters, digits and underscores, starting with a letter",
				),
		)
		.max(100)
		.optional(),
	assigneeId: shortId.nullable().optional(),
	projectId: shortId.optional(),
	cycleIds: z.array(shortId).max(100).optional(),
	parentId: shortId.optional(),
	labelId: shortId.optional(),
	archived: z.boolean().optional(),
	intake: z.boolean().optional(),
	text: z.string().max(200).optional(),
	offset: z.number().int().nonnegative().optional(),
	limit: z.number().int().min(1).max(MAX_QUERY_LIMIT),
});

const storageInput = z.object({
	bytes: z.number().int().nonnegative(),
	limit: z.number().nonnegative(),
	seed: z.number().int().nonnegative().optional(),
	recount: z.boolean().optional(),
});

const insightScope = z.union([
	z.object({ teamId: shortId }).strict(),
	z.object({ projectId: shortId }).strict(),
]);

/**
 * The outcome of {@link WorkspaceDO.mutate}, mirroring a socket client's ack or reject. `proposed`
 * is what an agent's mutation proposed instead of making, for the agent to be told.
 */
export type MutateResult =
	| { ok: true; version: number; proposed: Proposal[] }
	| { ok: false; reason: RejectReason; message: string };

/**
 * The outcome of filing a request once: the new request, or with `existing` the id of the one
 * with the same title already waiting, in which case nothing was written.
 */
export type FileOnceResult =
	| { ok: true; version: number; proposed: Proposal[]; existing: string | null }
	| { ok: false; reason: RejectReason; message: string };

/**
 * The outcome of managing webhooks or GitHub connections, which only admins may do, or a
 * person's own notification settings.
 */
export type WebhookResult<T> =
	{ ok: true; value: T } | { ok: false; reason: RejectReason; message: string };

/**
 * How a GitHub delivery went, as the HTTP status to answer GitHub with: accepted, not shaped like
 * a delivery, a signature that does not match, or no such connection.
 */
export type GitHubDeliveryResult = { status: 202 | 400 | 401 | 404 };

/** Per-socket state. Stored as an attachment so it survives hibernation. */
interface SocketState {
	userId: string;
	/** The session the socket was opened with, which the gateway checked at the handshake. */
	sessionId: string;
	/** When that session runs out. A socket's messages are refused from then on. */
	expiresAt: number;
	clientId: string | null;
	/** True once the socket has said hello and been caught up; only live sockets get broadcasts. */
	live: boolean;
	/** The last version the socket has been sent a delta through, so the next starts after it. */
	through: number;
}

/** One instance per workspace. Owns the workspace's data and fans changes out to clients. */
/**
 * The member row as the write transaction stands: the row a mutation was queued with can
 * outlive a role or membership change while preparation awaited, so the transaction grants
 * what the row inside it says, and a membership that ended refuses.
 */
function revalidateMember(db: Db, member: schema.MemberRow): schema.MemberRow {
	const current = activeMember(db, member.userId);
	if (!current) throw new MutationRejected("forbidden", "Not a member of this workspace");
	return current;
}

/** The steps of the workspace alarm, each run on its own (see WorkspaceDO#step). */
export type AlarmStep =
	| "snapshot-captures"
	| "signals"
	| "cycles"
	| "reminders"
	| "automations"
	| "recurring"
	| "panels"
	| "compaction"
	| "pushes"
	| "webhooks"
	| "digests"
	| "requester-notices"
	| "backfill";
/** What `noteAlarmStep` hears of: the steps, and members' changes that fail for a reason of ours. */
export type AlarmNote = AlarmStep | "changes";
type StepPause = { until: number; failures: number };
/**
 * Failures in a row of a step, whether failed sends are among them, and whether a note of it may
 * stand. A note that could not be taken away leaves one with no failures, so a later run tries again.
 */
type StepStreak = { failures: number; sends: boolean; noted: boolean };
const stepStreakKey = (name: AlarmStep) => `alarm-step-failing:${name}`;
/** After this many failures in a row, the object says so through `noteAlarmStep`. */
export const STEP_FAILURES_NOTED = 3;
/**
 * How a step that returned went. Nothing: it worked. `failed`: everything it tried to send failed.
 * `idle`: it had nothing to send, which says nothing about whether sending works.
 */
type StepOutcome = "failed" | "idle" | undefined;
/** What a sender answers when it had nobody to send to, such as with email off. */
export type SendResult = "skipped" | undefined;

/** Who filed a request, for its page. */
export interface RequesterOfRequest {
	email: string;
	/** The decision whose email did not go, and when it was last tried. */
	unsent: { accepted: boolean; at: number } | null;
}

/** What a log may say of an error: its kind and code. A message can hold an address or a row. */
function faultOf(error: unknown): { kind: string; code?: string } {
	const kind = error instanceof Error ? error.name : typeof error;
	const code = error instanceof Error && "code" in error ? error.code : undefined;
	return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? { kind, code } : { kind };
}

/** An address the email service refuses by itself is that address's fault, not the deployment's. */
function refusedAddress(error: unknown): boolean {
	const code = error instanceof Error && "code" in error ? error.code : undefined;
	return typeof code === "string" && code.startsWith("E_RECIPIENT_");
}

/**
 * Sends each, and answers `failed` when none went out and one failed for a reason of ours. With
 * `every`, one that failed is enough, whatever else went out.
 */
async function sendEach<T>(
	items: readonly T[],
	send: (item: T) => Promise<SendResult>,
	message: string,
	{ every = false }: { every?: boolean } = {},
): Promise<StepOutcome> {
	let sent = 0;
	let failed = 0;
	await Promise.all(
		items.map((item) =>
			send(item).then(
				(result) => {
					if (result !== "skipped") sent++;
				},
				(error: unknown) => {
					console.error(message, faultOf(error));
					if (!refusedAddress(error)) failed++;
				},
			),
		),
	);
	if (every && failed > 0) return "failed";
	if (sent > 0) return undefined;
	return failed > 0 ? "failed" : "idle";
}
const stepPauseKey = (name: AlarmStep) => `alarm-step-pause:${name}`;
export const STEP_PAUSE_FIRST_MS = 5 * 60_000;
export const STEP_PAUSE_MAX_MS = 6 * 60 * 60_000;
/**
 * Called as each alarm step starts. It does nothing; tests replace it to make one step throw and see
 * that the others still run.
 */
export const alarmStepProbe = { start(_name: AlarmStep): void {} };
/**
 * How long a socket stays open after a change on it failed for a reason of ours, by how often that
 * change failed before. Closing the socket has the client send the change again within a second, as
 * its own pauses start over with each connection that works, so the pauses are made here, for every
 * client. A change that fails once more after the last of them is refused. Tests shorten them.
 */
export const changeRetry = { waits: [0, 2_000, 5_000, 15_000, 30_000, 60_000, 120_000] };
/** A change nobody sent again for this long starts over. */
const CHANGE_FORGOTTEN_MS = 60 * 60_000;
type FailingChange = { failures: number; at: number; noted: boolean };
/** A change that was not applied, and that the client sends again on its next socket. */
class ChangeWaits extends Error {}

/** When the alarm could not work out its next time: it looks again in an hour. */
const ALARM_FALLBACK_MS = 60 * 60_000;

export class WorkspaceDO extends DurableObject {
	readonly #db: Db;
	readonly #env: Cloudflare.Env;
	#sealer: Promise<WebhookSealer | null> | null = null;
	#webhookSealerErrorLogged = false;
	#replyKeyErrorLogged = false;
	/** Requests whose decision a person is sending again now. */
	readonly #resendingNotices = new Set<string>();
	#activeSnapshotCaptures = new Map<
		symbol,
		{ memberId: string; capture: ReturnType<typeof readSnapshotResponse> }
	>();
	/**
	 * Where a move (move.ts) has the workspace: frozen while it moves out, sealed once it has, or
	 * taking a move's rows in. Kept in storage too; this saves reading it on every message.
	 */
	#move: "frozen" | "sealed" | "importing" | null = null;

	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, env);
		this.#env = env;
		this.#db = drizzle(ctx.storage, { schema });
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
		void ctx.blockConcurrencyWhile(async () => {
			// Streams are local to their creating instance. Any retained captures are orphaned.
			ctx.storage.transactionSync(() =>
				pruneSnapshotCaptures(ctx.storage, Number.POSITIVE_INFINITY),
			);
			// A sealed workspace has moved, and nothing runs here even after its copy is deleted.
			this.#move = moveStateAtStart(ctx.storage, Date.now());
			if (this.#move === "sealed") return;
			// A frozen workspace migrates too, so that it reads as the code expects. A migration that
			// writes rows fails until the freeze ends, and the object with it, so the move gives up.
			await migrate(this.#db, migrations);
			if (this.#move === "frozen") {
				// Its alarm waits for the move, and ends the freeze if the move died.
				const until = freezeEnds(ctx.storage);
				if (until !== null && (await ctx.storage.getAlarm()) === null) {
					await ctx.storage.setAlarm(until);
				}
				return;
			}
			// A half-filled copy runs nothing either, until the move that fills it starts it.
			if (this.#move === null) {
				// An object reached only by an id has no name to scope seals to. Webhook operations
				// refuse it through #webhookSealer; do not break every other use of the object here.
				// When the first page of the backfill says more, the continuation is prompt — but
				// never at the cost of an alarm already due. One clock reading times it all.
				const now = Date.now();
				let backfillMore = false;
				if (ctx.id.name) {
					try {
						const sealer = await this.#webhookSealer();
						const transact = <T>(fn: () => T): T => ctx.storage.transactionSync(fn);
						await maintainWebhookSecrets(this.#db, sealer, transact);
						await maintainGitHubSecrets(this.#db, sealer, transact);
						const repliesMore = await this.#replyKeyBackfill(sealer, transact);
						const intakeMore = await this.#intakeKeyBackfill(sealer, transact);
						backfillMore = repliesMore || intakeMore;
					} catch (error) {
						if (!(error instanceof SecretsKeyError)) throw error;
						console.error("webhook secrets: sealing key invalid; webhook operations unavailable", {
							setting: error.setting,
						});
						// The digests need no key, so they backfill even while sealing is unavailable.
						const transact = <T>(fn: () => T): T => ctx.storage.transactionSync(fn);
						const repliesMore = await this.#replyKeyBackfill(null, transact);
						const intakeMore = await this.#intakeKeyBackfill(null, transact);
						backfillMore = repliesMore || intakeMore;
					}
				}
				const alarmAt = await ctx.storage.getAlarm();
				if (backfillMore) {
					// The first page says more: continue promptly — but never delay an alarm
					// already due, and never leave the rest behind a far-future one.
					if (alarmAt === null || alarmAt > now) await ctx.storage.setAlarm(now);
				} else if (alarmAt === null) {
					await ctx.storage.setAlarm(now + COMPACTION_INTERVAL_MS);
				}
			}
		});
	}

	// RPC, called by the app worker after it has verified membership.

	/** Full workspace state. Also refreshes the requesting member's profile. */
	snapshot(member: MemberProfile): Snapshot {
		const profile = memberProfile.parse(member);
		this.#write(() => refreshMember(this.#db, profile, Date.now()));
		this.#write(() => expireConnectSeals(this.#db, Date.now()));
		return readSnapshot(this.ctx.storage, this.#db, profile.id);
	}

	/** The authorized gateway transfers this body's bytes without cloning the snapshot over RPC. */
	async snapshotResponse(
		member: MemberProfile,
		chunkBytes?: number,
		memoryBytes?: number,
	): Promise<Response> {
		const profile = memberProfile.parse(member);
		const moving = () =>
			new Response(MOVING_MESSAGE, {
				status: 503,
				headers: { "Cache-Control": "no-store" },
			});
		if (this.#away()) return moving();
		this.#write(() => refreshMember(this.#db, profile, Date.now()));
		this.#write(() => expireConnectSeals(this.#db, Date.now()));
		// Schedule cleanup before storing any chunks, so a crash after capture cannot strand them.
		const expiry = Date.now() + SNAPSHOT_IDLE_MS;
		const alarm = await this.ctx.storage.getAlarm();
		if (this.#away()) return moving();
		if (alarm === null || alarm > expiry) await this.ctx.storage.setAlarm(expiry);
		if (this.#away()) return moving();
		if (!activeMember(this.#db, profile.id)) {
			return new Response("Workspace not found", {
				status: 404,
				headers: { "Cache-Control": "no-store" },
			});
		}
		this.#reapSnapshotCaptures(Date.now());
		const busy = () =>
			new Response("Snapshot capacity is busy; retry shortly", {
				status: 503,
				headers: { "Cache-Control": "no-store", "Retry-After": "5" },
			});
		if (
			this.#activeSnapshotCaptures.size >= 32 ||
			[...this.#activeSnapshotCaptures.values()].filter((entry) => entry.memberId === profile.id)
				.length >= 4
		) {
			return busy();
		}
		const token = Symbol();
		try {
			const capture = readSnapshotResponse(
				this.ctx.storage,
				this.#db,
				profile.id,
				() => !this.#away() && !!activeMember(this.#db, profile.id),
				() => this.#activeSnapshotCaptures.delete(token),
				chunkBytes,
				memoryBytes,
			);
			this.#activeSnapshotCaptures.set(token, { memberId: profile.id, capture });
			return capture.response;
		} catch (error) {
			if (error instanceof SnapshotCapacityError) return busy();
			throw error;
		}
	}

	#reapSnapshotCaptures(now: number): void {
		pruneSnapshotCaptures(this.ctx.storage, now);
		for (const { capture } of this.#activeSnapshotCaptures.values()) {
			if (capture.until <= now) capture.abort("Snapshot capture expired; retry");
		}
	}

	/** When the next capture runs out. It only looks: the alarm's own step does the cleanup. */
	#nextCaptureExpiry(): number {
		return Math.min(
			nextSnapshotExpiry(this.ctx.storage) ?? Number.POSITIVE_INFINITY,
			...[...this.#activeSnapshotCaptures.values()].map(({ capture }) => capture.until),
		);
	}

	/**
	 * An issue whole, with its comments, history, open proposals and pull requests, for the page of
	 * an archived one, which replicas hold slim. The gateway passes the verified member, as for the
	 * snapshot. A read writes nothing, so the member must already be one here: someone removed, or
	 * never seen, is refused. An id this workspace has no live issue by, such as another
	 * workspace's, is not found.
	 */
	issueDetails(member: MemberProfile, input: unknown): WebhookResult<IssueDetails> {
		const request = v.safeParse(issueDetailsRequest, input);
		if (!request.success) return { ok: false, reason: "invalid", message: "Invalid issue id" };
		return this.#read(member, () => {
			const details = findIssueDetails(this.#db, request.output.issueId);
			return details
				? { ok: true, value: details }
				: { ok: false, reason: "not_found", message: "Issue not found" };
		});
	}

	/**
	 * Every archived issue whole, every team's or one's, with their comments and history, in one
	 * answer: what v0.21.0's exports ask for. Kept as it was for that build until a later protocol
	 * bump; newer clients ask for `archivedIssuesPage`. An archive too large for one answer is
	 * `"too_large"`, never cut short: that build would save a short file without a word.
	 */
	archivedIssues(
		member: MemberProfile,
		input: unknown,
	): WebhookResult<ArchivedIssues | "too_large"> {
		const request = v.safeParse(archivedIssuesRequest, input);
		if (!request.success) return { ok: false, reason: "invalid", message: "Invalid team id" };
		return this.#read(member, () => ({
			ok: true,
			value: findArchivedIssues(this.#db, request.output.teamId),
		}));
	}

	/**
	 * A page of archived issues whole, every team's or one's, with their comments and history, for
	 * exports. Paged so that no answer outgrows the RPC limit, however large the archive.
	 */
	archivedIssuesPage(member: MemberProfile, input: unknown): WebhookResult<ArchivedIssuesPage> {
		const request = v.safeParse(archivedIssuesPageRequest, input);
		if (!request.success) return { ok: false, reason: "invalid", message: "Invalid archive page" };
		return this.#read(member, () => ({
			ok: true,
			value: findArchivedIssuesPage(this.#db, request.output),
		}));
	}

	/**
	 * The shareable secrets of a team's ways in, for admins only: the request form link's key
	 * and the intake email address's key, or null for each that is off. They never replicate;
	 * this is the one read that hands them out, and the audit log hears nothing of it.
	 */
	async teamIntakeKeys(
		member: MemberProfile,
		teamId: string,
	): Promise<WebhookResult<{ formKey: string | null; emailKey: string | null }>> {
		const refused = this.#read(member, () => {
			const row = activeMember(this.#db, member.id);
			if (!row || !isAdminRole(row.role)) {
				return {
					ok: false as const,
					reason: "forbidden" as const,
					message: "Only workspace admins can read a team's intake keys",
				};
			}
			const team = this.#db.select().from(schema.teams).where(eq(schema.teams.id, teamId)).get();
			if (!team)
				return { ok: false as const, reason: "not_found" as const, message: "Team not found" };
			return { ok: true as const, value: { form: team.intakeFormKey, email: team.intakeEmailKey } };
		});
		if (!refused.ok) return refused;
		// The admin's read opens the envelopes beside any transaction; a row no key of this
		// deployment opens answers null rather than anything it holds, and logs fixed words only.
		const sealer = await this.#sealerOrNull();
		const open = async (stored: string | null): Promise<string | null> => {
			if (stored === null || !isSealedSecret(stored)) return stored;
			if (!sealer) {
				this.#intakeKeyLogOnce();
				return null;
			}
			try {
				return await sealer.open(stored);
			} catch {
				this.#intakeKeyLogOnce();
				return null;
			}
		};
		return {
			ok: true,
			value: { formKey: await open(refused.value.form), emailKey: await open(refused.value.email) },
		};
	}

	#intakeKeyUnreadableLogged = false;
	#intakeKeyLogOnce(): void {
		if (this.#intakeKeyUnreadableLogged) return;
		this.#intakeKeyUnreadableLogged = true;
		console.error("intake keys: a stored key cannot be opened; reads answer without it");
	}

	/**
	 * A read-only preview of a draft rule on a live issue, for admins. It evaluates the same
	 * trigger, conditions, destinations and comment template as a firing, but writes nothing:
	 * no draft, issue, comment, rule log, counter, notification or delivery.
	 */
	rulePreview(member: MemberProfile, input: unknown): WebhookResult<RulePreview> {
		const request = v.safeParse(rulePreviewRequest, input);
		if (!request.success) return { ok: false, reason: "invalid", message: "Invalid rule preview" };
		return this.#read(member, () => {
			const row = activeMember(this.#db, member.id);
			if (!row || !isAdminRole(row.role)) {
				return {
					ok: false,
					reason: "forbidden",
					message: "Only workspace admins can preview rules",
				};
			}
			try {
				const preview = evaluateRulePreview(this.#db, request.output);
				return preview
					? { ok: true, value: preview }
					: { ok: false, reason: "not_found", message: "Issue not found" };
			} catch (error) {
				if (!(error instanceof MutationRejected)) throw error;
				return { ok: false, reason: error.reason, message: error.message };
			}
		});
	}

	/** Takes a membership as D1 has it now: a join, a new role, or someone who came back. */
	syncMember(member: MemberProfile): void {
		this.#write(() => upsertMember(this.#db, memberProfile.parse(member), Date.now()));
	}

	/**
	 * Takes the profile a request came with, and says whether they are a member here. Someone who was
	 * removed stays so: only `syncMember` brings them back.
	 */
	refreshMember(member: MemberProfile): boolean {
		const profile = memberProfile.parse(member);
		this.#write(() => refreshMember(this.#db, profile, Date.now()));
		return activeMember(this.#db, profile.id) !== undefined;
	}

	removeMember(userId: string): void {
		this.#write(() => removeMember(this.#db, userId, Date.now()));
		this.#closeSocketsOf(userId);
	}

	/**
	 * Called for someone who deleted their account, whether or not they are still a member here.
	 * The gateway repeats it until it hears that it worked, and doing it twice is harmless.
	 */
	forgetPerson(userId: string): void {
		const id = z.string().min(1).parse(userId);
		this.#write(() => forgetPerson(this.#db, id, Date.now()));
		this.#closeSocketsOf(id);
	}

	#closeSocketsOf(userId: string): void {
		for (const ws of this.ctx.getWebSockets()) {
			if (socketState(ws).userId === userId) {
				ws.close(CloseCode.Forbidden, "Removed from workspace");
			}
		}
	}

	/**
	 * Closes the user's sockets that were opened with any of these sessions, which have just
	 * ended: signed out, revoked, or ended by a password reset. Their clients sign in again, or
	 * reconnect with the session they have now.
	 */
	endSessions(userId: string, sessionIds: string[]): void {
		const ended = new Set(z.array(z.string()).parse(sessionIds));
		for (const ws of this.ctx.getWebSockets()) {
			const state = socketState(ws);
			if (state.userId === userId && ended.has(state.sessionId)) {
				ws.close(CloseCode.SessionEnded, "Session ended");
			}
		}
	}

	// RPC for server-side clients, such as MCP tools acting for a member. They read slices of
	// the workspace instead of keeping a replica, and write through the same mutations.

	/**
	 * Who filed a request through a form or by email, for its page: their address, and the
	 * decision whose email did not go (skipped or failed), which only a person sends again. Null
	 * for a request nobody filed that way, or one whose requester left no address.
	 */
	requesterOf(issueId: string): RequesterOfRequest | null {
		const row = readRequester(this.#db, issueId);
		if (!row) return null;
		const unsent = readUnsent(this.#db, issueId);
		return {
			email: row.requester.email,
			// A newer decision that waits for the sweep replaces the one that did not go.
			unsent:
				unsent && row.requester.notice === null
					? { accepted: unsent.accepted, at: unsent.at }
					: null,
		};
	}

	/**
	 * Sends once more, for a person who pressed it, the decision whose email did not go. Never
	 * sent again by itself, and only one press at a time is taken: a second gets "none".
	 */
	async resendRequesterNotice(issueId: string): Promise<"sent" | "skipped" | "failed" | "none"> {
		if (this.#resendingNotices.has(issueId)) return "none";
		const unsent = readUnsent(this.#db, issueId);
		const row = readRequester(this.#db, issueId);
		if (!unsent || !row || row.requester.notice !== null) return "none";
		this.#resendingNotices.add(issueId);
		try {
			let sealer: WebhookSealer | null = null;
			try {
				sealer = await this.#webhookSealer();
			} catch (error) {
				if (!(error instanceof SecretsKeyError)) throw error;
				return "failed";
			}
			const prepared = await prepareReplyKey(row.requester.replyKey, sealer);
			if (!prepared) return "failed";
			if (prepared.stored !== row.requester.replyKey) {
				this.ctx.storage.transactionSync(() =>
					this.#db
						.update(schema.requesters)
						.set({ replyKey: prepared.stored, replyKeyHash: prepared.digest })
						.where(eq(schema.requesters.issueId, issueId))
						.run(),
				);
			}
			const notice: RequesterNotice = {
				issueId,
				workspaceId: row.requester.workspaceId,
				email: row.requester.email,
				accepted: unsent.accepted,
				reply: row.requester.reply,
				request: { title: row.title },
				team: row.team,
				replyKey: prepared.plaintext,
			};
			// A request deleted meanwhile took its requester along, and nothing is kept for it.
			const note = () => this.#noteUnsent(notice);
			try {
				const result = await this.sendRequesterNotice(notice);
				if (result === "skipped") {
					note();
					return "skipped";
				}
				this.ctx.storage.transactionSync(() => forgetUnsent(this.#db, issueId));
				return "sent";
			} catch (error) {
				console.error("email: decision on a request not sent", error);
				note();
				return "failed";
			}
		} finally {
			this.#resendingNotices.delete(issueId);
		}
	}

	/** Teams and members, for resolving keys and names. */
	directory(): Directory {
		return readDirectory(this.#db);
	}

	issues(query: IssueQuery): Issue[] {
		return findIssues(this.#db, issueQuery.parse(query));
	}

	issuePage(query: IssueQuery, expectedVersion?: number): (IssuePage & { version: number }) | null {
		const version = currentVersion(this.#db);
		// Both this check and the search are synchronous, so a write cannot reorder the rows
		// between them. A later page with an obsolete version must start the search over.
		if (expectedVersion !== undefined && expectedVersion !== version) return null;
		return { ...findIssuePage(this.#db, issueQuery.parse(query)), version };
	}

	waiting(
		memberId: string,
		limit = 25,
		after?: string,
		teamIds?: readonly string[],
	): Promise<WaitingPage | null> {
		return waitingPage(
			this.#db,
			shortId.parse(memberId),
			z.number().int().min(1).max(50).parse(limit),
			shortId.optional().parse(after),
			teamIdList.parse(teamIds),
		);
	}

	waitingWorkspace(memberId: string, limit = 25, after?: string): WorkspaceWaitingPage | null {
		return workspaceWaitingPage(
			this.#db,
			shortId.parse(memberId),
			z.number().int().min(1).max(50).parse(limit),
			shortId.optional().parse(after),
		);
	}

	changes(since?: number, limit = 25, teamIds?: readonly string[]): Promise<ChangePage> {
		return changePage(
			this.#db,
			z.number().int().nonnegative().optional().parse(since),
			z.number().int().min(1).max(50).parse(limit),
			teamIdList.parse(teamIds),
		);
	}

	issue(id: string): Issue | null {
		return findIssueById(this.#db, shortId.parse(id)) ?? null;
	}

	/** A live issue that may be sent to an external review service. */
	flowsReviewIssue(id: string): Issue | null {
		return findFlowsIssue(this.#db, shortId.parse(id));
	}

	/** The gateway has admitted the source and selected its one configured Track mapping. */
	flowsSourceEvent(sourceId: string, keyId: string, target: unknown, raw: string | null) {
		if (this.#move) return { status: 503 } as const;
		const parsed = flowsTarget.safeParse(target);
		if (!parsed.success) return { status: 400 } as const;
		return this.#write(() =>
			writeFlowsEvent(this.#db, parsed.data, sourceId, keyId, raw, Date.now()),
		).response;
	}

	/** The gateway has checked the session and its workspace membership. */
	flowsTimeline(memberId: string, issueId: string, releaseKey: string) {
		if (this.#move || !activeMember(this.#db, memberId) || !this.flowsReviewIssue(issueId))
			return null;
		return readFlowsTimeline(this.#db, issueId, flowsReleaseKey.parse(releaseKey));
	}

	canReadAttachment(issueId: string, path: string, teamIds?: readonly string[]): boolean {
		return (
			!this.#move &&
			canReadAttachment(this.#db, shortId.parse(issueId), z.string().max(2048).parse(path), teamIds)
		);
	}

	issueByKey(teamKey: string, number: number): Issue | null {
		return (
			findIssueByKey(this.#db, z.string().parse(teamKey), z.number().int().parse(number)) ?? null
		);
	}

	comments(issueId: string): ReturnType<typeof findComments> {
		return findComments(this.#db, shortId.parse(issueId));
	}

	/**
	 * Takes `bytes` of the workspace's file quota for an upload, if `limit` allows. The gateway
	 * calls it before storing a file and gives the space back if storing fails.
	 */
	reserveFileStorage(input: {
		bytes: number;
		limit: number;
		seed?: number;
		recount?: boolean;
	}): StorageReservation {
		return reserveFileStorage(this.#db, storageInput.parse(input));
	}

	releaseFileStorage(bytes: number): void {
		releaseFileStorage(this.#db, z.number().int().nonnegative().parse(bytes));
	}

	/** Drops the count of the workspace's file bytes, which goes stale while there is no quota. */
	forgetFileStorage(): void {
		forgetFileStorage(this.#db);
	}

	/** A team's or a project's issues and their status changes, for insights. */
	insightSource(scope: InsightScope): { issues: InsightIssue[]; activities: Activity[] } {
		return findInsightSource(this.#db, insightScope.parse(scope));
	}

	projectTeams(): Map<string, string[]> {
		return findProjectTeams(this.#db);
	}

	commentTeam(commentId: string): string | undefined {
		return findCommentTeam(this.#db, shortId.parse(commentId));
	}

	/** A live project's updates, the latest first. */
	projectUpdates(projectId: string): ProjectUpdate[] {
		return findProjectUpdates(this.#db, shortId.parse(projectId));
	}

	/** An issue's relations, from either side. */
	relations(issueId: string): IssueRelation[] {
		return findRelations(this.#db, shortId.parse(issueId));
	}

	/** An issue's open proposals, oldest first. */
	proposals(issueId: string): Proposal[] {
		return issueProposals(this.#db, shortId.parse(issueId));
	}

	/** The pull requests on GitHub that mention an issue, oldest first. */
	pullRequests(issueId: string): PullRequest[] {
		return findPullRequests(this.#db, shortId.parse(issueId));
	}

	lastSortOrder(): string | null {
		return lastSortOrder(this.#db);
	}

	/**
	 * Applies a mutation exactly as a socket client's would be: same validation, same
	 * idempotency by mutation id, same broadcast. Also refreshes the member's profile.
	 */
	async mutate(
		member: MemberProfile,
		clientId: string,
		mutationId: string,
		body: unknown,
		undoGroup?: string,
		/** Set by the MCP gateway alone, so that what agents write is recorded as such. */
		via?: "mcp",
	): Promise<MutateResult> {
		const profile = memberProfile.parse(member);
		shortId.parse(clientId);
		shortId.parse(mutationId);
		this.#write(() => refreshMember(this.#db, profile, Date.now()));
		const row = activeMember(this.#db, profile.id);
		if (!row) return { ok: false, reason: "forbidden", message: "Not a workspace member" };

		const mutation = v.safeParse(mutationSchema, body);
		if (!mutation.success) {
			return { ok: false, reason: "invalid", message: formatIssues(mutation.issues) };
		}
		try {
			const group =
				profile.role === "agent" && undoGroup && /^[a-f0-9]{64}$/.test(undoGroup)
					? undoGroup
					: undefined;
			const result = await this.#enqueueMutation(
				row,
				clientId,
				mutationId,
				mutation.output,
				group,
				undefined,
				via === "mcp" ? via : undefined,
			);
			return { ok: true, version: result.version, proposed: result.proposed ?? [] };
		} catch (error) {
			if (!(error instanceof MutationRejected)) throw error;
			return { ok: false, reason: error.reason, message: error.message };
		}
	}

	/**
	 * Applies mutations in order, each as {@link mutate} would, and stops at the first that fails,
	 * whose result comes last. For a server writing many at once, such as a demo sandbox's sample
	 * data: a call each would cross to the object's jurisdiction and back every time.
	 */
	async mutateMany(
		clientId: string,
		steps: readonly { member: MemberProfile; mutationId: string; body: unknown }[],
	): Promise<MutateResult[]> {
		const results: MutateResult[] = [];
		const parsed = z
			.array(z.object({ member: memberProfile, mutationId: shortId, body: z.unknown() }))
			.parse(steps);
		for (const { member, mutationId, body } of parsed) {
			const result = await this.mutate(member, clientId, mutationId, body);
			results.push(result);
			if (!result.ok) break;
		}
		return results;
	}

	/**
	 * Files a request in a team's intake, as {@link mutate} would, unless one with the same title
	 * (ignoring ASCII case) is still waiting there: then nothing is written and `existing` names
	 * it. The look happens inside the write's own queue item and transaction, so of two callers at
	 * the same moment the second gets the first one's request. For reports many agents may send
	 * about the same thing. A skipped call needs no receipt because it writes nothing and
	 * the MCP gateway assigns a fresh mutation id to every call.
	 */
	async fileRequestOnce(
		member: MemberProfile,
		clientId: string,
		mutationId: string,
		body: unknown,
	): Promise<FileOnceResult> {
		const profile = memberProfile.parse(member);
		shortId.parse(clientId);
		shortId.parse(mutationId);
		const mutation = v.safeParse(mutationSchema, body);
		if (!mutation.success) {
			return { ok: false, reason: "invalid", message: formatIssues(mutation.issues) };
		}
		const create = mutation.output;
		if (create.name !== "issue.create" || create.args.intake !== true) {
			return {
				ok: false,
				reason: "invalid",
				message: "Only a new request in intake is filed once",
			};
		}
		this.#write(() => refreshMember(this.#db, profile, Date.now()));
		const row = activeMember(this.#db, profile.id);
		if (!row) return { ok: false, reason: "forbidden", message: "Not a workspace member" };
		const { teamId, title } = create.args;
		let existing: string | null = null;
		try {
			const result = await this.#enqueueMutation(
				row,
				clientId,
				mutationId,
				create,
				undefined,
				() => {
					existing = findWaitingRequestByTitle(this.#db, teamId, title) ?? null;
					return existing !== null;
				},
			);
			return { ok: true, version: result.version, proposed: result.proposed ?? [], existing };
		} catch (error) {
			if (!(error instanceof MutationRejected)) throw error;
			return { ok: false, reason: error.reason, message: error.message };
		}
	}

	sourcesForAdmin(
		memberId: string,
	): WebhookResult<(Source & { generation?: string; feedbackGeneration?: string })[]> {
		const member = activeMember(this.#db, memberId);
		if (!member || !isAdminRole(member.role)) {
			return {
				ok: false,
				reason: "forbidden",
				message: "Only workspace admins can manage sources",
			};
		}
		this.#write(() => expireConnectSeals(this.#db, Date.now()));
		const grants = this.#db
			.select()
			.from(schema.feedbackGrants)
			.where(isNull(schema.feedbackGrants.revokedAt))
			.all();
		return {
			ok: true,
			value: this.#db
				.select()
				.from(schema.sources)
				.all()
				.map((row) => ({
					...toSource(row),
					generation: restoreGenerationOf(this.#db, row.id),
					feedbackGeneration: grants.find((grant) => grant.sourceId === row.id)?.generation,
				})),
		};
	}

	/** Gateway only. A connection may take back an unused source after undo or a failed exchange. */
	removeConnectedSource(sourceId: string, holder: string) {
		return this.#write(() => removeConnectedSource(this.#db, sourceId, holder, Date.now())).status;
	}

	releaseConnectedSource(sourceId: string, holder: string) {
		this.#write(() => releaseConnectedSource(this.#db, sourceId, holder, Date.now()));
	}

	finishConnectedSourceRemoval(sourceId: string, holder: string, reason: string) {
		return this.#write(() =>
			finishConnectedSourceRemoval(this.#db, sourceId, holder, reason, Date.now()),
		).status;
	}

	/** A D1 key can outlive its source after a failed cleanup. Revoking it still requires an admin. */
	revokeSourceKey(memberId: string, command: KeyRevocation): WebhookResult<{ id: string }> {
		const member = activeMember(this.#db, memberId);
		if (!member || !isAdminRole(member.role))
			return {
				ok: false,
				reason: "forbidden",
				message: "Only workspace admins can manage sources",
			};
		try {
			this.#write(() => {
				const now = Date.now();
				const changes = new ChangeSet(this.#db, memberId, now);
				liveConnectSeal(this.#db, changes, command.id);
				revokeSourceKey(this.#db, memberId, command, now);
				return changes.result();
			});
			return { ok: true, value: { id: command.id } };
		} catch (error) {
			if (!(error instanceof MutationRejected)) throw error;
			return { ok: false, reason: error.reason, message: error.message };
		}
	}

	/** Gateway only. The caller has already verified this member's current role in D1. */
	restoreSource(memberId: string, command: SourceRestore): WebhookResult<RestoreCounts> {
		const member = activeMember(this.#db, memberId);
		if (!member || !isAdminRole(member.role))
			return {
				ok: false,
				reason: "forbidden",
				message: "Sources and signals need an owner or admin to import.",
			};
		try {
			const result = this.#write(() => restoreSource(this.#db, memberId, command, Date.now()));
			return { ok: true, value: result.counts };
		} catch (error) {
			if (!(error instanceof MutationRejected)) throw error;
			return { ok: false, reason: error.reason, message: error.message };
		}
	}

	manageSource(
		memberId: string,
		command: SourceAdminAction,
	):
		| WebhookResult<Source & { keyId?: string; generation?: string; feedbackGeneration?: string }>
		| { ok: false; reason: "invalid"; message: string; retryAfter: number } {
		const member = activeMember(this.#db, memberId);
		if (!member || !isAdminRole(member.role)) {
			return {
				ok: false,
				reason: "forbidden",
				message: "Only workspace admins can manage sources",
			};
		}
		try {
			const result = this.#write(() => manageSource(this.#db, memberId, command, Date.now()));
			return { ok: true, value: result.source };
		} catch (error) {
			if (error instanceof SourceLimit)
				return { ok: false, reason: "invalid", message: error.message, retryAfter: 86400 };
			if (!(error instanceof MutationRejected)) throw error;
			return { ok: false, reason: error.reason, message: error.message };
		}
	}

	// RPC for webhook settings. The gateway passes the verified member, as for `mutate`, and the
	// workspace's current link, since only the gateway knows the slug and the app's origin.

	/** The workspace's webhooks and their latest deliveries. */
	webhooks(member: MemberProfile): WebhookResult<WebhookList> {
		return this.#manage(member, () => listWebhooks(this.#db));
	}

	/** Adds a webhook. Its secret is in the result, and never again. */
	async createWebhook(
		member: MemberProfile,
		link: WorkspaceLink,
		input: WebhookInput,
	): Promise<WebhookResult<{ webhook: Webhook; secret: string }>> {
		// Rights before the key's health, so a stranger is refused before learning the key is bad.
		const refusal = this.#adminRefusal(member, "webhooks");
		if (refusal) return refusal;
		const secret = newWebhookSecret();
		let storedSecret: string;
		try {
			storedSecret = await this.#storedWebhookSecret(secret);
		} catch (error) {
			if (!(error instanceof SecretsKeyError)) throw error;
			return { ok: false, reason: "invalid", message: `${error.setting} is invalid` };
		}
		// Rights may change while the secret seals, so check them again beside the transaction.
		return this.#manage(member, () => {
			saveLink(this.#db, link);
			const now = Date.now();
			const created = createWebhook(this.#db, link, input, now, secret, storedSecret);
			this.#audit(member, "webhook.created", webhookTarget(created.webhook), now);
			return created;
		});
	}

	updateWebhook(
		member: MemberProfile,
		link: WorkspaceLink,
		id: string,
		patch: WebhookPatch,
	): WebhookResult<Webhook> {
		return this.#manage(member, () => {
			saveLink(this.#db, link);
			const now = Date.now();
			const before = findWebhookRow(this.#db, shortId.parse(id));
			const webhook = updateWebhook(this.#db, link, shortId.parse(id), patch, now);
			for (const change of before ? webhookChanges(before, webhook) : []) {
				this.#audit(member, "webhook.updated", webhookTarget(webhook), now, change);
			}
			return webhook;
		});
	}

	deleteWebhook(member: MemberProfile, id: string): WebhookResult<null> {
		return this.#manage(member, () => {
			const before = findWebhookRow(this.#db, shortId.parse(id));
			deleteWebhook(this.#db, shortId.parse(id));
			if (before) this.#audit(member, "webhook.deleted", webhookTarget(before), Date.now());
			return null;
		});
	}

	/**
	 * Removes every webhook that sets off one agent, for the gateway taking back a connection it
	 * made (its rollback, or its undo token, which it has checked): no member is named. Only
	 * the gateway calls this. A webhook made for an agent in a connection is the only kind that
	 * names an agent the connection's own request has just made. Answers how many went.
	 */
	removeConnectedWebhooksOf(agentId: string): number {
		const parsed = shortId.safeParse(agentId);
		if (!parsed.success) return 0;
		return this.ctx.storage.transactionSync(() => {
			const rows = findWebhookRowsOf(this.#db, parsed.data);
			for (const row of rows) {
				deleteWebhook(this.#db, row.id);
				recordAudit(
					this.#db,
					{ actorId: null, action: "webhook.deleted", target: webhookTarget(row) },
					Date.now(),
				);
			}
			return rows.length;
		});
	}

	async rotateWebhookSecret(member: MemberProfile, id: string): Promise<WebhookResult<string>> {
		// Rights before the key's health, so a stranger is refused before learning the key is bad.
		const refusal = this.#adminRefusal(member, "webhooks");
		if (refusal) return refusal;
		const secret = newWebhookSecret();
		let storedSecret: string;
		try {
			storedSecret = await this.#storedWebhookSecret(secret);
		} catch (error) {
			if (!(error instanceof SecretsKeyError)) throw error;
			return { ok: false, reason: "invalid", message: `${error.setting} is invalid` };
		}
		// Rights may change while the secret seals, so check them again beside the transaction.
		return this.#manage(member, () => {
			const now = Date.now();
			rotateSecret(this.#db, shortId.parse(id), now, secret, storedSecret);
			const webhook = findWebhookRow(this.#db, shortId.parse(id));
			if (webhook) this.#audit(member, "webhook.secretRotated", webhookTarget(webhook), now);
			return secret;
		});
	}

	/** Sends the webhook a `webhook.test` event. */
	testWebhook(member: MemberProfile, link: WorkspaceLink, id: string): WebhookResult<null> {
		const result = this.#manage(member, () => {
			saveLink(this.#db, link);
			queueTest(this.#db, shortId.parse(id), Date.now());
			return null;
		});
		if (result.ok) this.#alarmSoon();
		return result;
	}

	// RPC for GitHub connections. Settings come through a gateway with the verified member, as for
	// webhooks. Deliveries come from GitHub through the GitHub gateway, which knows nothing about
	// them: they are authenticated here, by their signature, before their body is read.

	githubConnections(member: MemberProfile): WebhookResult<GitHubConnection[]> {
		return this.#manage(member, () => listGitHubConnections(this.#db), "GitHub connections");
	}

	/** Adds a connection. Its secret is in the result, and never again. */
	async createGitHubConnection(
		member: MemberProfile,
	): Promise<WebhookResult<{ connection: GitHubConnection; secret: string }>> {
		// Rights before the key's health, so a stranger is refused before learning the key is bad.
		const refusal = this.#adminRefusal(member, "GitHub connections");
		if (refusal) return refusal;
		const secret = newGitHubSecret();
		let storedSecret: string;
		try {
			storedSecret = await this.#storedWebhookSecret(secret);
		} catch (error) {
			if (!(error instanceof SecretsKeyError)) throw error;
			return { ok: false, reason: "invalid", message: `${error.setting} is invalid` };
		}
		// Rights may change while the secret seals, so check them again beside the transaction.
		return this.#manage(
			member,
			() => {
				const now = Date.now();
				const created = createGitHubConnection(this.#db, member.id, now, secret, storedSecret);
				const row = findGitHubRow(this.#db, created.connection.id);
				if (row) this.#audit(member, "github.connected", githubTarget(row), now, { app: false });
				return created;
			},
			"GitHub connections",
		);
	}

	/**
	 * Connects an installation of the deployment's GitHub App. The gateway has checked, with
	 * GitHub, that the member can reach the installation; only an admin may connect one.
	 */
	connectGitHubApp(
		member: MemberProfile,
		installation: { id: string; account: string | null },
	): WebhookResult<GitHubConnection> {
		const { id, account } = githubInstallation.parse(installation);
		return this.#manage(
			member,
			() => {
				const now = Date.now();
				// Connecting one that is already connected keeps it, and is no news.
				const known = this.#db
					.select({ id: schema.githubConnections.id })
					.from(schema.githubConnections)
					.where(eq(schema.githubConnections.installationId, id))
					.get();
				const connection = connectGitHubApp(this.#db, { id, account }, member.id, now);
				const row = known ? undefined : findGitHubRow(this.#db, connection.id);
				if (row) this.#audit(member, "github.connected", githubTarget(row), now, { app: true });
				return connection;
			},
			"GitHub connections",
		);
	}

	async rotateGitHubSecret(member: MemberProfile, id: string): Promise<WebhookResult<string>> {
		// Rights before the key's health, so a stranger is refused before learning the key is bad.
		const refusal = this.#adminRefusal(member, "GitHub connections");
		if (refusal) return refusal;
		const secret = newGitHubSecret();
		let storedSecret: string;
		try {
			storedSecret = await this.#storedWebhookSecret(secret);
		} catch (error) {
			if (!(error instanceof SecretsKeyError)) throw error;
			return { ok: false, reason: "invalid", message: `${error.setting} is invalid` };
		}
		// Rights may change while the secret seals, so check them again beside the transaction.
		return this.#manage(
			member,
			() => {
				rotateGitHubSecret(this.#db, shortId.parse(id), storedSecret);
				const row = findGitHubRow(this.#db, shortId.parse(id));
				if (row) this.#audit(member, "github.secretRotated", githubTarget(row), Date.now());
				return secret;
			},
			"GitHub connections",
		);
	}

	deleteGitHubConnection(member: MemberProfile, id: string): WebhookResult<null> {
		return this.#manage(
			member,
			() => {
				const row = findGitHubRow(this.#db, shortId.parse(id));
				deleteGitHubConnection(this.#db, shortId.parse(id));
				if (row) this.#audit(member, "github.disconnected", githubTarget(row), Date.now());
				return null;
			},
			"GitHub connections",
		);
	}

	// RPC for the audit log (audit.ts). The workspace records most events itself; the gateway
	// reports the changes made in the app's database: people, invitations, agents, the workspace.

	/** Keeps an event the gateway reports, after its change was made. False for an invalid one. */
	audit(event: unknown): boolean {
		const parsed = v.safeParse(gatewayAuditEvent, event);
		if (!parsed.success) return false;
		this.ctx.storage.transactionSync(() => recordAudit(this.#db, parsed.output, Date.now()));
		return true;
	}

	/** A page of the audit log, the newest first, for admins. Nothing is written. */
	auditLog(member: MemberProfile, input: unknown): WebhookResult<AuditPage> {
		const request = v.safeParse(auditPageRequest, input);
		if (!request.success) return { ok: false, reason: "invalid", message: "Invalid page" };
		const row = activeMember(this.#db, memberProfile.parse(member).id);
		if (!row || !isAdminRole(row.role)) {
			return {
				ok: false,
				reason: "forbidden",
				message: "Only workspace admins can read the audit log",
			};
		}
		return { ok: true, value: readAuditPage(this.#db, request.output.before) };
	}

	// RPC for a person's own notification settings. Agents have none: webhooks tell them.

	notificationSettings(member: MemberProfile): WebhookResult<NotificationSettings> {
		return this.#own(member, (id) => readSettings(this.#db, id));
	}

	updateNotificationSettings(
		member: MemberProfile,
		patch: unknown,
	): WebhookResult<NotificationSettings> {
		const parsed = v.safeParse(notificationSettingsPatch, patch);
		if (!parsed.success) {
			return { ok: false, reason: "invalid", message: "Invalid notification settings" };
		}
		return this.#own(member, (id) => updateSettings(this.#db, id, parsed.output, Date.now()));
	}

	/**
	 * Turns a member's email off, from the link in an email. The gateway has checked the link's
	 * signature, which stands in for a session. False when they are no longer a member.
	 */
	unsubscribe(memberId: string): boolean {
		const id = shortId.parse(memberId);
		return this.ctx.storage.transactionSync(() => {
			const member = activeMember(this.#db, id);
			if (!member || member.role === "agent") return false;
			unsubscribe(this.#db, id, Date.now());
			return true;
		});
	}

	/**
	 * Sends a member a digest of the inbox news they left unread. Track's app sends it as email;
	 * without an app that does, nothing is sent. Called by the alarm, outside any transaction, at
	 * most once per digest: a failure loses that email rather than sending it twice.
	 */
	protected async sendInboxDigest(_digest: InboxDigest): Promise<SendResult> {
		return "skipped";
	}

	/**
	 * Pushes a member's news to the devices they asked for it on, as it happens. Track's app sends
	 * Web Push; without an app that does, nothing is sent. Called by the alarm, outside any
	 * transaction, at most once per notice.
	 */
	protected async sendPush(_notice: PushNotice): Promise<SendResult> {
		return "skipped";
	}

	/**
	 * Emails whoever filed a request through a form or by email the decision on it. Does nothing
	 * here; the app's Worker overrides it, as it does `sendInboxDigest`.
	 */
	/**
	 * Sends a decision from the sweep, and keeps in this object's own storage that it did not go
	 * (skipped or failed), so the request's page can say so and a person can send it once more.
	 */
	async #sendNotingUnsent(notice: RequesterNotice): Promise<SendResult> {
		const note = () => this.#noteUnsent(notice);
		let result: SendResult;
		try {
			result = await this.sendRequesterNotice(notice);
		} catch (error) {
			note();
			throw error;
		}
		if (result === "skipped") note();
		else this.ctx.storage.transactionSync(() => forgetUnsent(this.#db, notice.issueId));
		return result;
	}

	#noteUnsent(notice: RequesterNotice): void {
		this.ctx.storage.transactionSync(() => {
			if (!readRequester(this.#db, notice.issueId)) return;
			const unsent = { accepted: notice.accepted, at: Date.now() };
			keepUnsent(this.#db, notice.issueId, unsent, notice.reply);
		});
	}

	protected async sendRequesterNotice(_notice: RequesterNotice): Promise<SendResult> {
		return "skipped";
	}

	/**
	 * The secret that signs the deployment's GitHub App's deliveries, or null where there is no
	 * app. None here; the app's Worker overrides it with its setting.
	 */
	protected githubAppSecret(): string | null {
		return null;
	}

	/**
	 * The events gateway has found this source's key in D1. Check the source's row, and that the key
	 * was not revoked since, before parsing.
	 */
	async sourceEvent(
		sourceId: string,
		keyId: string,
		raw: string | null,
		workspaceUrl: string,
	): Promise<SourceEventResult> {
		// Web Crypto is asynchronous, so the receipt proof is prepared outside the synchronous
		// write. Admission parses and validates the same event again inside the transaction.
		const feedback = feedbackEventFromRaw(raw);
		const projectionHash = feedback ? await feedbackProjectionHash(feedback) : undefined;
		return this.#write(() =>
			processSourceEvent(this.#db, sourceId, keyId, raw, workspaceUrl, Date.now(), projectionHash),
		).response;
	}

	/**
	 * A status board post from the bearer of one of the workspace's keys (AGT-363). The key's
	 * program names its board in the path; the body is checked and written whole. No member
	 * check: the key itself is the leave to write, as with source events. Nothing broadcasts:
	 * boards are read on the overview, not synced.
	 */
	putStatusBoard(key: string, input: unknown): { status: number } {
		if (this.#away()) return { status: 503 };
		let result: { status: number } = { status: 500 };
		this.ctx.storage.transactionSync(() => {
			result = putStatusBoard(this.#db, key, input, Date.now());
		});
		return result;
	}

	/** The workspace's boards, for a member's overview. */
	readStatusBoards(member: MemberProfile): StoredBoard[] | null {
		const profile = memberProfile.safeParse(member);
		if (!profile.success) return null;
		if (!activeMember(this.#db, profile.data.id)) return null;
		return listStatusBoards(this.#db);
	}

	/**
	 * Restores exported boards on an import (AGT-363). Each is checked as a post would be; one
	 * past the shape is dropped rather than stopping the rest, and the workspace's limit holds.
	 * Only a member with the workspace's admin rights.
	 */
	restoreStatusBoards(
		member: MemberProfile,
		boards: unknown[],
	): { restored: number; dropped: number } {
		const profile = memberProfile.safeParse(member);
		if (!profile.success) return { restored: 0, dropped: boards.length };
		const row = activeMember(this.#db, profile.data.id);
		if (!row || !isAdminRole(row.role)) return { restored: 0, dropped: boards.length };
		let restored = 0;
		let dropped = 0;
		this.ctx.storage.transactionSync(() => {
			for (const entry of boards) {
				if (
					typeof entry !== "object" ||
					entry === null ||
					typeof (entry as { key?: unknown }).key !== "string"
				) {
					dropped++;
					continue;
				}
				const { key, ...body } = entry as {
					key: string;
					title: string;
					asOf: number;
					sections: unknown;
				};
				const result = putStatusBoard(this.#db, key, body, Date.now());
				if (result.status === 200) restored++;
				else dropped++;
			}
		});
		return { restored, dropped };
	}

	/** Removes a board. Only a member with the workspace's admin rights. */
	removeStatusBoard(member: MemberProfile, key: string): boolean {
		const profile = memberProfile.safeParse(member);
		if (!profile.success) return false;
		const row = activeMember(this.#db, profile.data.id);
		if (!row || !isAdminRole(row.role)) return false;
		let removed = false;
		this.ctx.storage.transactionSync(() => {
			removed = removeStatusBoard(this.#db, key);
		});
		return removed;
	}

	openPanel(member: MemberProfile, input: unknown) {
		return this.#panel(
			member,
			input,
			openPanelInput,
			(row, data) => this.#write(() => openPanel(this.#db, row, data, Date.now())).response,
		);
	}

	submitPosition(member: MemberProfile, input: unknown) {
		return this.#panel(
			member,
			input,
			submitPositionInput,
			(row, data) => this.#write(() => submitPosition(this.#db, row, data, Date.now())).response,
		);
	}

	getPanel(member: MemberProfile, input: unknown) {
		return this.#panel(member, input, getPanelInput, (row, data) => getPanel(this.#db, row, data));
	}

	#panel<T>(
		member: MemberProfile,
		input: unknown,
		shape: v.GenericSchema<unknown, T>,
		fn: (row: schema.MemberRow, data: T) => PanelView,
	): WebhookResult<PanelView> {
		if (this.#move) return { ok: false, reason: "conflict", message: MOVING_MESSAGE };
		const profile = memberProfile.safeParse(member);
		const parsed = v.safeParse(shape, input);
		if (!profile.success || !parsed.success)
			return {
				ok: false,
				reason: "invalid",
				message: parsed.issues ? formatIssues(parsed.issues) : "Invalid member profile",
			};
		this.#write(() => refreshMember(this.#db, profile.data, Date.now()));
		const row = activeMember(this.#db, profile.data.id);
		if (!row) return { ok: false, reason: "forbidden", message: "Not a workspace member" };
		try {
			return { ok: true, value: fn(row, parsed.output) };
		} catch (error) {
			if (!(error instanceof MutationRejected)) throw error;
			return { ok: false, reason: error.reason, message: error.message };
		}
	}

	// The work-run gateway checks the workspace and actor before calling these methods.
	registerWorkRun(actor: string, input: unknown) {
		const parsed = v.safeParse(registerWorkRunInput, input);
		if (!parsed.success) return { status: 400, error: "Invalid registration" } as const;
		if (this.#move) return { status: 503, error: MOVING_MESSAGE } as const;
		return this.#write(() =>
			registerWorkRun(this.#db, shortId.parse(actor), parsed.output, Date.now()),
		).response;
	}

	findWorkRun(actor: string, input: unknown) {
		const parsed = v.safeParse(findWorkRunInput, input);
		if (!parsed.success) return { status: 400, error: "Invalid lookup" } as const;
		if (this.#move) return { status: 503, error: MOVING_MESSAGE } as const;
		return findWorkRun(this.#db, shortId.parse(actor), parsed.output.issue);
	}

	/** An owner or admin's read of the issue's current approval, for the issue page. */
	workRunApproval(actor: string, input: unknown) {
		const parsed = v.safeParse(findWorkRunInput, input);
		if (!parsed.success) return { status: 400, error: "Invalid lookup" } as const;
		if (this.#move) return { status: 503, error: MOVING_MESSAGE } as const;
		return workRunApproval(this.#db, shortId.parse(actor), parsed.output.issue);
	}

	claimWorkRun(actor: string, input: unknown, hash: string) {
		const parsed = v.safeParse(claimWorkRunInput, input);
		if (!parsed.success || !v.safeParse(workRunTokenHash, hash).success) {
			return { status: 400, error: "Invalid claim" } as const;
		}
		if (this.#move) return { status: 503, error: MOVING_MESSAGE } as const;
		return this.#write(() =>
			claimWorkRun(this.#db, shortId.parse(actor), parsed.output, hash, Date.now()),
		).response;
	}

	reportWorkRun(actor: string, input: unknown, hash: string) {
		const parsed = v.safeParse(reportWorkRunInput, input);
		if (!parsed.success || !v.safeParse(workRunTokenHash, hash).success) {
			return { status: 400, error: "Invalid report" } as const;
		}
		if (this.#move) return { status: 503, error: MOVING_MESSAGE } as const;
		return this.#write(() =>
			reportWorkRun(this.#db, shortId.parse(actor), parsed.output, hash, Date.now()),
		).response;
	}

	reconcileWorkRun(actor: string, input: unknown) {
		const parsed = v.safeParse(reconcileWorkRunInput, input);
		if (!parsed.success) return { status: 400, error: "Invalid reconciliation" } as const;
		if (this.#move) return { status: 503, error: MOVING_MESSAGE } as const;
		return this.#write(() =>
			reconcileWorkRun(this.#db, shortId.parse(actor), parsed.output, Date.now()),
		).response;
	}

	/** A delivery from a GitHub connection's webhook. */
	async github(input: unknown): Promise<GitHubDeliveryResult> {
		const parsed = githubDelivery.safeParse(input);
		if (!parsed.success) return { status: 400 };
		const delivery = parsed.data;
		const verified = await verifyGitHubDelivery(
			this.#db,
			delivery,
			this.githubAppSecret(),
			await this.#sealerOrNull(),
		);
		if (verified === null) return { status: 404 };
		if (!verified) return { status: 401 };
		this.#write(() => applyGitHubDelivery(this.#db, delivery, Date.now()));
		return { status: 202 };
	}

	// Requests from people who need not be members, through a team's public form or its intake
	// email address. The gateway has checked the workspace exists and who may send them; the
	// channel's key is what admits them.

	/** The team a request form's key opens, or null for a form that is off or never was. */
	async intakeForm(key: string): Promise<IntakeTarget | null> {
		const resolution = await findIntake(this.#db, "form", z.string().max(64).parse(key));
		// What the row stores is the write's business; a probe names the team and no more.
		return resolution && { teamId: resolution.teamId, teamName: resolution.teamName };
	}

	/** The team an intake email key reaches, or null for an address that is off or never was. */
	async intakeEmail(key: string): Promise<IntakeTarget | null> {
		const resolution = await findIntake(this.#db, "email", z.string().max(64).parse(key));
		return resolution && { teamId: resolution.teamId, teamName: resolution.teamName };
	}

	/**
	 * Whether the mail the email gateway identified as `deliveryId` was filed already, as a request
	 * or a reply. Email Routing may deliver a mail again, and the gateway asks before it counts or
	 * stores anything. Writes nothing.
	 */
	intakeDelivered(deliveryId: string): boolean {
		const parsed = v.safeParse(emailDeliveryId, deliveryId);
		return parsed.success && wasDelivered(this.#db, parsed.output);
	}

	/**
	 * Files a request through a team's channel. False when it is off, or the request invalid. A mail
	 * filed already is taken again and files nothing.
	 */
	async fileRequest(input: unknown): Promise<boolean> {
		const parsed = v.safeParse(intakeRequest, input);
		if (!parsed.success) return false;
		const request = parsed.output;
		const { deliveryId } = request;
		if (deliveryId && wasDelivered(this.#db, deliveryId)) return true;
		// The key resolves beside the transaction, since its digest is asynchronous. What the
		// write grants is validated again inside it: fileRequest files nothing unless the row
		// still stores exactly the key value the resolution read, so a key renewed or turned off
		// since the read cannot authorize a stale write.
		const resolution = await findIntake(this.#db, request.via, request.key);
		// The lookup's await gives a concurrent filing time to land: a delivery whose receipt
		// exists by now is the success it was, even where the route has just changed under it.
		if (!resolution) return deliveryId !== null && wasDelivered(this.#db, deliveryId);
		let filed = false;
		this.#write(() => {
			const now = Date.now();
			// The delivery is checked again inside the transaction, as fileReply does: the
			// digest's await beside it leaves a concurrent duplicate room to reach the receipt
			// insert otherwise, which fails rather than answering the success that filed it.
			if (deliveryId && wasDelivered(this.#db, deliveryId)) {
				filed = true;
				return { version: currentVersion(this.#db), ops: [] };
			}
			const outcome = fileRequest(this.#db, request, resolution, now);
			filed = outcome !== null;
			if (!outcome) return { version: currentVersion(this.#db), ops: [] };
			if (deliveryId) recordDelivery(this.#db, deliveryId, outcome.result.version, now);
			return outcome.result;
		});
		return filed;
	}

	/**
	 * Where a reply to `key` would be filed: the address the decision on its request went to, the
	 * only sender whose replies it takes, or null for a key no request has or a deleted request. The
	 * email gateway asks with the key alone before it reads the message, so mail to a made-up
	 * address costs no parsing, and compares the sender once it has. Writes nothing.
	 */
	async replyTarget(key: string): Promise<{ email: string } | null> {
		const parsed = z.string().max(64).safeParse(key);
		const request = parsed.success
			? await findReplyRequest(this.#db, parsed.data, await this.#sealerOrNull())
			: null;
		return request && { email: request.email };
	}

	/**
	 * Files a requester's reply to the decision on their request as a comment on it. False for a
	 * key no request has, another sender, a deleted request, or a reply that is invalid. A mail
	 * filed already is taken again and files nothing.
	 */
	async fileReply(input: unknown): Promise<boolean> {
		const parsed = v.safeParse(requesterReply, input);
		if (!parsed.success) return false;
		const reply = parsed.output;
		const { deliveryId } = reply;
		if (deliveryId && wasDelivered(this.#db, deliveryId)) return true;
		// The key resolves beside the transaction, since opening seals is asynchronous. What the
		// write grants is validated again inside it: the delivery is checked there, and fileReply
		// holds the write to the same requester, sender and stored key the resolution read, so two
		// deliveries of one mail cannot both file, and a key rotated or removed since the read
		// cannot authorize a stale write.
		const target = await findReplyTarget(
			this.#db,
			{ key: reply.key, from: reply.from },
			await this.#sealerOrNull(),
		);
		if (!target) return false;
		let filed = false;
		this.#write(() => {
			const now = Date.now();
			if (deliveryId && wasDelivered(this.#db, deliveryId)) {
				filed = true;
				return { version: currentVersion(this.#db), ops: [] };
			}
			const outcome = fileReply(this.#db, reply, target, now);
			filed = outcome !== null;
			if (!outcome) return { version: currentVersion(this.#db), ops: [] };
			if (deliveryId) recordDelivery(this.#db, deliveryId, outcome.version, now);
			return outcome;
		});
		return filed;
	}

	/** Follows a change of the workspace's slug, so webhook payloads link to the right place. */
	relink(slug: string): void {
		this.ctx.storage.transactionSync(() => renameLink(this.#db, z.string().min(1).parse(slug)));
	}

	/**
	 * Reads for a backup of the workspace (backup.ts): the dump's statements run together and are
	 * rolled back. Called by the app's backup entrypoint, which only a Worker bound to it reaches.
	 */
	backupRead(statements: string[]): BackupRow[][] {
		return readForBackup(this.ctx.storage, statements);
	}

	// RPC for moving the workspace to another object (move.ts), which the app worker does from its
	// daily run when the deployment keeps workspaces in a jurisdiction. Nothing else calls these.

	/**
	 * Freezes the workspace for a move to `to` and says what it holds, or that it moved before. Its
	 * sockets close, and clients reconnect, to wherever the app sends them by then.
	 */
	async moveOut(token: string, to: string): Promise<MoveOut> {
		const out = freezeForMove(this.ctx.storage, this.#db, token, to, Date.now());
		if (!out.frozen) return out;
		this.#move = "frozen";
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.close(1012, "Workspace moving");
			} catch {
				// Already closing.
			}
		}
		// The alarm's work waits for the move. If the move dies, the alarm ends the freeze.
		const until = freezeEnds(this.ctx.storage);
		if (until !== null) await this.ctx.storage.setAlarm(until);
		return out;
	}

	/** The next page of the frozen workspace's rows, about `chars` of them at most. */
	moveRead(token: string, cursor: MoveCursor, chars?: number): MovePage {
		return readForMove(this.ctx.storage, token, cursor, Date.now(), chars);
	}

	/** Seals the workspace once its copy is checked: it refuses everything from then on. */
	async moveSeal(token: string): Promise<void> {
		this.ctx.storage.transactionSync(() => {
			sealForMove(this.ctx.storage, token, Date.now());
			pruneSnapshotCaptures(this.ctx.storage, Number.POSITIVE_INFINITY);
		});
		this.#move = "sealed";
		for (const { capture } of this.#activeSnapshotCaptures.values()) {
			capture.abort(MOVING_MESSAGE);
		}
		await this.ctx.storage.deleteAlarm();
	}

	/** Deletes a sealed old copy after the move, keeping its seal. */
	moveForget(): Promise<void> {
		return forgetSealed(this.ctx, Date.now());
	}

	/** Ends the freeze of a move that gave up, so the workspace works where it is. */
	moveThaw(token: string): Thawed {
		const thawed = thawAfterMove(this.ctx.storage, token);
		if (thawed === "thawed") {
			this.#move = null;
			this.#alarmSoon();
		}
		return thawed;
	}

	/** Empties this object, if it holds no live workspace, to take the rows of a move. */
	async moveIn(token: string, manifest: MoveManifest): Promise<void> {
		if (!mayImport(this.ctx.storage, this.#db)) {
			throw new Error("This object holds a workspace, so it can't take another's rows.");
		}
		await this.ctx.storage.deleteAll();
		await migrate(this.#db, migrations);
		beginImport(this.ctx.storage, token, manifest);
		this.#move = "importing";
	}

	/** Writes a page of the moving workspace's rows. */
	moveWrite(token: string, page: MoveRows[]): void {
		writeForMove(this.ctx.storage, token, page);
	}

	/** Checks the copied rows against what the workspace held. */
	moveCheck(token: string, manifest: MoveManifest): void {
		checkCopy(this.ctx.storage, this.#db, token, manifest);
	}

	/** A hash of each table's rows, for the two ends of a move to compare. */
	moveDigest(): Promise<Record<string, string>> {
		return digestTables(this.ctx.storage);
	}

	/** Ends a move into this object, which holds the workspace from now on, and runs its alarm. */
	async moveStart(version: number): Promise<void> {
		endImport(this.ctx.storage, this.#db, version);
		this.#move = null;
		await this.ctx.storage.setAlarm(Date.now());
	}

	/** Permanently deletes the workspace's data. Called after the workspace itself is deleted. */
	async destroy(): Promise<void> {
		for (const ws of this.ctx.getWebSockets()) ws.close(CloseCode.Forbidden, "Workspace deleted");
		await this.ctx.storage.deleteAlarm();
		await this.ctx.storage.deleteAll();
		this.#move = null;
	}

	// WebSocket lifecycle

	override async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/socket" || request.headers.get("Upgrade") !== "websocket") {
			return new Response("Not found", { status: 404 });
		}
		// The client tries again shortly, by when the app sends it to where the workspace is.
		if (this.#away()) return new Response(MOVING_MESSAGE, { status: 503 });
		const userId = request.headers.get(MEMBER_HEADER);
		if (!userId || !activeMember(this.#db, userId)) {
			return new Response("Missing member", { status: 400 });
		}
		const session = socketSession.safeParse(parseJson(request.headers.get(SESSION_HEADER)));
		if (!session.success) return new Response("Missing session", { status: 400 });

		const link = v.safeParse(workspaceLink, parseJson(request.headers.get(LINK_HEADER)));
		if (link.success) this.ctx.storage.transactionSync(() => saveLink(this.#db, link.output));

		const { 0: client, 1: server } = new WebSocketPair();
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment({
			userId,
			sessionId: session.data.id,
			expiresAt: session.data.expiresAt,
			clientId: null,
			live: false,
			through: 0,
		} satisfies SocketState);
		return new Response(null, { status: 101, webSocket: client });
	}

	override webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
		if (closeIfExpired(ws, socketState(ws))) return;
		if (this.#away()) {
			ws.close(1012, "Workspace moving");
			return;
		}
		const message = typeof raw === "string" ? v.safeParse(clientMessage, parseJson(raw)) : null;
		if (!message?.success) {
			ws.close(CloseCode.InvalidMessage, "Invalid message");
			return;
		}
		try {
			if (message.output.type === "hello") this.#hello(ws, message.output);
			else this.#mutate(ws, message.output.id, message.output.mutation);
		} catch (error) {
			// The client reconnects and resends pending mutations; mutation ids keep that safe.
			console.error("sync: unexpected error", faultOf(error));
			ws.close(1011, "Internal error");
		}
	}

	override webSocketClose(ws: WebSocket, code: number, reason: string): void {
		try {
			ws.close(code, reason);
		} catch {
			// Already closed, or the code is one that cannot be sent back (1005/1006).
		}
	}

	/**
	 * Moves teams' cycles on at their boundaries, reminds assignees of issues due today, runs teams'
	 * automations, makes the issues of templates on a schedule, compacts the log when that is due,
	 * and sends the pushes, webhook deliveries and inbox digests that are.
	 */
	override async alarm(): Promise<void> {
		if (this.#move === "sealed" || this.#move === "importing") return;
		if (this.#move === "frozen") {
			// A move under way: its work waits. One that died lets the freeze lapse, and work resumes.
			const until = freezeEnds(this.ctx.storage);
			if (until !== null && until > Date.now()) {
				await this.ctx.storage.setAlarm(until);
				return;
			}
			thaw(this.ctx.storage);
			this.#move = null;
		}
		// Each step runs on its own: one that throws, for any row, leaves the others to run and the
		// next alarm to be set. A step that keeps failing waits longer each time (see #step).
		let next: number | null = null;
		try {
			next = await this.#alarmSteps();
		} finally {
			await this.ctx.storage.setAlarm(next ?? Date.now() + ALARM_FALLBACK_MS);
		}
	}

	/** The alarm's work, step by step. Returns when the next alarm is due. */
	async #alarmSteps(): Promise<number> {
		const now = Date.now();
		const step = (name: AlarmStep, work: () => StepOutcome | void | Promise<StepOutcome | void>) =>
			this.#step(name, now, work);
		await step("snapshot-captures", () => {
			this.#reapSnapshotCaptures(now);
		});
		await step("signals", () => {
			this.#broadcast(this.ctx.storage.transactionSync(() => pruneExpiredSignals(this.#db, now)));
		});
		// Deliveries these queue go out below, in this same run.
		await step("cycles", () => {
			this.#broadcast(this.ctx.storage.transactionSync(() => advanceCycles(this.#db, now)));
		});
		await step("reminders", () => {
			this.#broadcast(this.ctx.storage.transactionSync(() => remindDue(this.#db, now)));
		});
		await step("automations", () => {
			this.#broadcast(this.ctx.storage.transactionSync(() => runAutomations(this.#db, now)));
		});
		await step("recurring", () => {
			this.#broadcast(this.ctx.storage.transactionSync(() => runRecurring(this.#db, now)));
		});
		await step("panels", () => {
			this.#broadcast(this.ctx.storage.transactionSync(() => revealDuePanels(this.#db, now)));
		});
		if (now >= this.#compactionDue()) {
			await step("compaction", () => {
				this.ctx.storage.transactionSync(() => {
					compact(this.#db, now, RETENTION);
					pruneDeliveries(this.#db, now);
					pruneAudit(this.#db, now);
					pruneExpiredFeedbackReceipts(this.#db, now);
					const value = String(now + COMPACTION_INTERVAL_MS);
					this.#db
						.insert(schema.meta)
						.values({ key: COMPACTION_DUE_KEY, value })
						.onConflictDoUpdate({ target: schema.meta.key, set: { value } })
						.run();
				});
			});
		}
		// First, as news is pushed as it happens: the reminders above included.
		await step("pushes", async () => {
			const pushes = this.ctx.storage.transactionSync(() => takeDuePushes(this.#db, Date.now()));
			return sendEach(pushes, (notice) => this.sendPush(notice), "push: inbox news not pushed");
		});
		const transact: Transact = (fn) => this.ctx.storage.transactionSync(fn);
		let sealer: WebhookSealer | null = null;
		let webhookDeliveryUnavailable = false;
		try {
			sealer = await this.#webhookSealer();
		} catch (error) {
			webhookDeliveryUnavailable = true;
			if (!this.#webhookSealerErrorLogged) {
				this.#webhookSealerErrorLogged = true;
				console.error("webhook: deliveries left pending; signing secrets unavailable", {
					reason:
						error instanceof SecretsKeyError
							? `${error.setting} is invalid`
							: error instanceof Error
								? error.message
								: "unknown",
				});
			}
		}
		let more = false;
		if (!webhookDeliveryUnavailable) {
			await step("webhooks", async () => {
				const tally = { claimed: 0, unreadable: 0 };
				more = await deliverDue(this.#db, transact, sealer, tally, this.ctx.storage.kv);
				// A receiver that does not answer is its owner's to fix. A secret that cannot be
				// read is this deployment's.
				if (tally.unreadable > 0) return "failed";
				return tally.claimed === 0 ? "idle" : undefined;
			});
		} else if ((nextDeliveryAt(this.#db) ?? Number.POSITIVE_INFINITY) <= now) {
			// Deliveries are due and none can be signed. Noted without the step's pause, so they
			// go out as soon as the key is put right.
			await this.#countStep("webhooks", "failed");
		}
		await step("digests", async () => {
			const digests = this.ctx.storage.transactionSync(() => takeDueDigests(this.#db, Date.now()));
			return sendEach(
				digests,
				(digest) => this.sendInboxDigest(digest),
				"email: inbox digest not sent",
				// A digest is sent at most once, so each one that failed is news somebody never got.
				{ every: true },
			);
		});
		await step("requester-notices", async () => {
			if (hasRequesterNotices(this.#db)) {
				const rows = this.ctx.storage.transactionSync(() => readRequesterNotices(this.#db));
				// An invalid configured key is a misconfiguration, not an unsealed deployment: nothing
				// is generated or persisted while it stands, so no plaintext key is written where the
				// operator means sealing. A deployment that never configures the key seals nothing and
				// keeps the legacy plaintext behavior, and a stored key nothing opens waits per row.
				let keysInvalid = false;
				let sealer: WebhookSealer | null = null;
				try {
					sealer = await this.#webhookSealer();
				} catch (error) {
					if (!(error instanceof SecretsKeyError)) throw error;
					keysInvalid = true;
				}
				const keys = new Map<string, PreparedReplyKey>();
				if (keysInvalid) {
					if (!this.#replyKeyErrorLogged) {
						this.#replyKeyErrorLogged = true;
						console.error(
							"secrets: the configured sealing key is invalid, so decisions wait unsent. Fix SECRETS_KEY (and SECRETS_KEY_PREVIOUS while rotating) to the deployment's keys",
						);
					}
				}
				for (const { requester } of rows) {
					if (keysInvalid) break;
					const key = await prepareReplyKey(requester.replyKey, sealer);
					if (key) {
						keys.set(requester.issueId, key);
					} else if (!this.#replyKeyErrorLogged) {
						this.#replyKeyErrorLogged = true;
						console.error(
							"secrets: a reply key no key of this deployment opens leaves its notice pending. Set SECRETS_KEY (and SECRETS_KEY_PREVIOUS while rotating) to the deployment's keys",
						);
					}
				}
				const notices = this.ctx.storage.transactionSync(() =>
					writeRequesterNotices(this.#db, rows, keys),
				);
				// With no usable key every decision waits unsent, which is a failure of ours.
				if (keys.size === 0) return rows.length > 0 ? "failed" : "idle";
				return sendEach(
					notices,
					(notice) => this.#sendNotingUnsent(notice),
					"email: decision on a request not sent",
				);
			}
			return "idle";
		});
		// The key backfill resumes a batch at a time, so a workspace with a long history catches
		// up without spending its cold start on it. Its rows reply through the fallback meanwhile.
		let backfillRemaining = false;
		await step("backfill", async () => {
			const repliesRemaining = this.ctx.id.name
				? await this.#replyKeyBackfill(sealer, transact)
				: false;
			const intakeRemaining = this.ctx.id.name
				? await this.#intakeKeyBackfill(sealer, transact)
				: false;
			backfillRemaining = repliesRemaining || intakeRemaining;
		});
		// Cycles were just moved on, reminders sent, automations run and scheduled issues made, so one
		// that is still due is a clock disagreement, or more than a batch: look again in a minute. A
		// step that failed waits for its pause instead, so it does not run again at once.
		const soon = (at: number | null) =>
			at === null ? Number.POSITIVE_INFINITY : Math.max(at, Date.now() + 60_000);
		const paused = (name: AlarmStep, at: number) => Math.max(at, this.#stepPausedUntil(name) ?? 0);
		// These two have no time of their own: one that failed is due again when its pause ends.
		const retry = (name: AlarmStep) => this.#stepPausedUntil(name) ?? Number.POSITIVE_INFINITY;
		const deliveryAt = nextDeliveryAt(this.#db);
		const nextDelivery =
			webhookDeliveryUnavailable && deliveryAt !== null
				? Math.max(deliveryAt, Date.now() + 60_000)
				: deliveryAt === null
					? Number.POSITIVE_INFINITY
					: paused("webhooks", deliveryAt);
		return more || backfillRemaining
			? Date.now()
			: Math.min(
					paused("snapshot-captures", this.#nextCaptureExpiry()),
					retry("requester-notices"),
					retry("backfill"),
					paused("compaction", this.#compactionDue()),
					nextDelivery,
					paused("digests", nextDigestAt(this.#db) ?? Number.POSITIVE_INFINITY),
					paused("pushes", nextPushAt(this.#db) ?? Number.POSITIVE_INFINITY),
					paused("signals", soon(nextSignalExpiry(this.#db))),
					paused("cycles", soon(nextCycleChange(this.#db, Date.now()))),
					paused("reminders", soon(nextReminderAt(this.#db, Date.now()))),
					paused("automations", soon(nextAutomationsAt(this.#db))),
					paused("recurring", soon(nextRecurringAt(this.#db))),
					paused("panels", soon(nextPanelDeadline(this.#db))),
				);
	}

	/**
	 * Runs one step of the alarm. A throw is logged with the step's name, never its data, and the step
	 * waits: 5 minutes after the first failure, doubling up to 6 hours, until it works again.
	 */
	async #step(
		name: AlarmStep,
		now: number,
		work: () => StepOutcome | void | Promise<StepOutcome | void>,
	): Promise<void> {
		const until = this.#stepPausedUntil(name);
		if (until !== null && until > now) return;
		try {
			alarmStepProbe.start(name);
			const outcome = await work();
			if (until !== null) this.ctx.storage.kv.delete(stepPauseKey(name));
			await this.#countStep(name, outcome ?? "ok");
		} catch (error) {
			const failures = (this.ctx.storage.kv.get<StepPause>(stepPauseKey(name))?.failures ?? 0) + 1;
			const wait = Math.min(STEP_PAUSE_MAX_MS, STEP_PAUSE_FIRST_MS * 2 ** (failures - 1));
			this.ctx.storage.kv.put(stepPauseKey(name), {
				until: now + wait,
				failures,
			} satisfies StepPause);
			console.error(
				`alarm: step ${name} failed (${failures} in a row); it waits ${Math.round(wait / 60_000)} minutes`,
				{
					kind: error instanceof Error ? error.name : typeof error,
				},
			);
			await this.#countStep(name, "threw");
		}
	}

	/** Keeps a step's failures in a row, and notes or clears them once there are enough. */
	async #countStep(name: AlarmStep, outcome: "ok" | "idle" | "failed" | "threw"): Promise<void> {
		const key = stepStreakKey(name);
		const streak = this.ctx.storage.kv.get<StepStreak>(key);
		if (outcome === "failed" || outcome === "threw") {
			const failures = (streak?.failures ?? 0) + 1;
			const enough = failures >= STEP_FAILURES_NOTED;
			this.ctx.storage.kv.put(key, {
				failures,
				sends: outcome === "failed" || streak?.sends === true,
				noted: enough || streak?.noted === true,
			} satisfies StepStreak);
			if (enough) await this.#tellAlarmStep(name, true);
		} else if (streak && (outcome === "ok" || !streak.sends)) {
			if (!streak.noted || (await this.#tellAlarmStep(name, false))) {
				this.ctx.storage.kv.delete(key);
			} else {
				const owed: StepStreak = { failures: 0, sends: false, noted: true };
				this.ctx.storage.kv.put(key, owed);
			}
		}
	}

	/** Returns whether it was noted. */
	async #tellAlarmStep(name: AlarmNote, failing: boolean): Promise<boolean> {
		try {
			await this.noteAlarmStep(name, failing);
			return true;
		} catch (error) {
			console.error(`alarm: step ${name}'s state could not be noted`, {
				kind: error instanceof Error ? error.name : typeof error,
			});
			return false;
		}
	}

	/**
	 * Hears that a step, or a member's change, keeps failing, and that it works again. Nothing here;
	 * the app's Worker overrides it, for `GET /health/jobs`.
	 */
	protected async noteAlarmStep(_step: AlarmNote, _failing: boolean): Promise<void> {}

	#stepPausedUntil(name: AlarmStep): number | null {
		return this.ctx.storage.kv.get<StepPause>(stepPauseKey(name))?.until ?? null;
	}

	// Message handlers. Each runs synchronously, so no other event can interleave with it.

	#hello(ws: WebSocket, hello: HelloMessage): void {
		if (hello.protocol !== PROTOCOL_VERSION) {
			ws.close(CloseCode.ProtocolMismatch, `Server speaks protocol ${PROTOCOL_VERSION}`);
			return;
		}
		const head = currentVersion(this.#db);
		if (hello.since > head || hello.since < oplogFloor(this.#db)) {
			send(ws, { type: "reset" });
			return;
		}

		const state = socketState(ws);
		let cursor = hello.since;
		while (cursor < head) {
			const ops = opsSince(this.#db, cursor, OPS_PAGE_SIZE, state.userId);
			const last = ops.at(-1);
			// A short page reaches the head: the versions after its last op were for others.
			const to = last && ops.length === OPS_PAGE_SIZE ? last.version : head;
			send(ws, { type: "delta", from: cursor + 1, to, ops });
			cursor = to;
		}

		ws.serializeAttachment({
			...state,
			clientId: hello.clientId,
			live: true,
			through: head,
		} satisfies SocketState);
		send(ws, { type: "ready", version: head });
	}

	#mutate(ws: WebSocket, id: string, body: unknown): void {
		const state = socketState(ws);
		if (!state.live || !state.clientId) {
			ws.close(CloseCode.InvalidMessage, "Send hello before mutating");
			return;
		}
		// It closes soon, and the client sends this again after the change that failed.
		if (this.#stalled.has(ws)) return;
		const member = activeMember(this.#db, state.userId);
		if (!member) {
			ws.close(CloseCode.Forbidden, "Not a workspace member");
			return;
		}
		const mutation = v.safeParse(mutationSchema, body);
		if (!mutation.success) {
			send(ws, { type: "reject", id, reason: "invalid", message: formatIssues(mutation.issues) });
			return;
		}

		const clientId = state.clientId;
		// Agents have no session, so what comes over a socket was typed in the app.
		const via = member.role === "agent" ? undefined : "app";
		void this.#enqueueMutation(
			member,
			clientId,
			id,
			mutation.output,
			undefined,
			undefined,
			via,
			ws,
		).then(
			(result) => {
				send(ws, { type: "ack", id, version: result.version });
			},
			(error) => {
				if (!(error instanceof MutationRejected)) {
					// It was logged, and the socket closes for the client to send it again. Closing it
					// must not depend on that either: an answer that never comes leaves it unsent.
					if (!(error instanceof ChangeWaits)) this.#stall(ws, 0, 1011, "Internal error");
					return;
				}
				send(ws, { type: "reject", id, reason: error.reason, message: error.message });
			},
		);
	}

	/**
	 * Sockets on which a change failed for a reason of ours, until they close. What comes after it
	 * waits too: it may build on that change, such as an edit of the issue it makes.
	 */
	readonly #stalled = new WeakSet<WebSocket>();
	/** Changes that failed for a reason of ours, by client and mutation id. */
	readonly #failingChanges = new Map<string, FailingChange>();
	/** A change was refused for a reason of ours, so the note of it stays until it runs out. */
	#changeGivenUp = false;

	/**
	 * A change failed for a reason of ours. Closes its socket, later each time, so that the client
	 * sends it again. One that failed every time is refused instead, so that its person hears of it
	 * and what they did after it goes on. Returns what the mutation ends with.
	 */
	#changeFailed(ws: WebSocket, key: string, name: Mutation["name"], error: unknown): Error {
		if (this.#away()) {
			this.#stall(ws, 0, 1012, "Workspace moving");
			return new ChangeWaits();
		}
		const now = Date.now();
		for (const [other, { at }] of this.#failingChanges) {
			if (now - at > CHANGE_FORGOTTEN_MS) this.#failingChanges.delete(other);
		}
		const failures = (this.#failingChanges.get(key)?.failures ?? 0) + 1;
		const wait = changeRetry.waits[failures - 1];
		const noted = failures >= STEP_FAILURES_NOTED || wait === undefined;
		console.error(`sync: change ${name} failed (${failures} in a row)`, faultOf(error));
		if (noted) this.ctx.waitUntil(this.#tellAlarmStep("changes", true));
		if (wait === undefined) {
			this.#failingChanges.delete(key);
			this.#changeGivenUp = true;
			return new MutationRejected("invalid", CHANGE_FAILED_MESSAGE);
		}
		this.#failingChanges.set(key, { failures, at: now, noted });
		this.#stall(ws, wait, 1011, "Internal error");
		return new ChangeWaits();
	}

	#stall(ws: WebSocket, wait: number, code: number, reason: string): void {
		this.#stalled.add(ws);
		const close = () => {
			try {
				ws.close(code, reason);
			} catch {
				// Already closing.
			}
		};
		if (wait === 0) close();
		else setTimeout(close, wait);
	}

	/** Forgets that a change failed, now that it went through or was refused for its own reason. */
	#changeSettled(key: string): void {
		const change = this.#failingChanges.get(key);
		if (!change) return;
		this.#failingChanges.delete(key);
		if (!change.noted || this.#changeGivenUp) return;
		if ([...this.#failingChanges.values()].some((other) => other.noted)) return;
		this.ctx.waitUntil(this.#tellAlarmStep("changes", false));
	}

	/**
	 * Applies a mutation in the object's one queue. Sealing a new intake key and digesting it
	 * are asynchronous, so the key material is prepared before the write, inside the queue item
	 * itself: the queue's order is the order the mutations arrived, exactly as the synchronous
	 * path applied them, and no write ever overlaps another.
	 */
	#mutationQueue: Promise<unknown> = Promise.resolve();

	#enqueueMutation(
		member: schema.MemberRow,
		clientId: string,
		mutationId: string,
		mutation: Mutation,
		undoGroup?: string,
		/** Checked inside the transaction, just before the write: true skips it, writing nothing. */
		skip?: () => boolean,
		via?: CommentVia,
		/** The socket it came over, if it did, which a failure of ours closes (see #changeFailed). */
		from?: WebSocket,
	): Promise<WriteResult> {
		const apply = async () => {
			const preparation = await this.#prepareMutation(mutation);
			return this.#write(() => {
				// Membership can change while queued. Even a skipped write can reveal an issue.
				const current = revalidateMember(this.#db, member);
				return applyMutation(
					this.#db,
					{ member: current, clientId, undoGroup, via },
					mutationId,
					mutation,
					Date.now(),
					preparation,
					skip,
				);
			});
		};
		const task = this.#mutationQueue.then(async () => {
			if (!from) return apply();
			if (this.#stalled.has(from)) throw new ChangeWaits();
			const key = JSON.stringify([clientId, mutationId]);
			try {
				const result = await apply();
				this.#changeSettled(key);
				return result;
			} catch (error) {
				if (!(error instanceof MutationRejected)) {
					throw this.#changeFailed(from, key, mutation.name, error);
				}
				this.#changeSettled(key);
				throw error;
			}
		});
		this.#mutationQueue = task.then(
			() => undefined,
			() => undefined,
		);
		return task;
	}

	/**
	 * The key material a team.update that opens a way in needs, sealed and digested where the
	 * deployment seals. An unavailable sealing key refuses the turn rather than writing a key
	 * plaintext where the deployment meant to seal; a deployment without the setting keeps its
	 * intentional plaintext rows, digested all the same.
	 */
	async #prepareMutation(mutation: Mutation): Promise<MutationPreparation | undefined> {
		if (mutation.name !== "team.update") return undefined;
		const { intakeForm, intakeEmail } = mutation.args.patch;
		if (intakeForm !== true && intakeEmail !== true) return undefined;
		let sealer: WebhookSealer | null;
		try {
			sealer = await this.#webhookSealer();
		} catch (error) {
			if (!(error instanceof SecretsKeyError)) throw error;
			throw new MutationRejected(
				"invalid",
				"The server's key sealing is unavailable; turning a way in is refused rather than stored unsealed",
			);
		}
		const material = async (plaintext: string) => ({
			plaintext,
			stored: sealer ? await sealer.seal(plaintext) : plaintext,
			digest: await intakeKeyDigest(plaintext),
		});
		return {
			intakeKeys: {
				...(intakeForm === true && { form: await material(newFormKey()) }),
				...(intakeEmail === true && { email: await material(newEmailKey()) }),
			},
		};
	}

	/** The deployment's secret-sealing settings. Tests and the app may narrow what the object gets. */
	protected secretsKeySettings(): SecretsKeySettings {
		return this.#env as unknown as SecretsKeySettings;
	}

	async #webhookSealer(): Promise<WebhookSealer | null> {
		this.#sealer ??= webhookSealer(this.secretsKeySettings(), this.ctx.id.name);
		return this.#sealer;
	}

	async #storedWebhookSecret(secret: string): Promise<string> {
		const sealer = await this.#webhookSealer();
		return sealer ? sealer.seal(secret) : secret;
	}

	/**
	 * One page of the reply-key backfill against the durable progress state, which survives
	 * restarts so a pass never re-reads the rows it already paged past. The state is one record
	 * — the seal context, the cursor and the completion time — because a configuration change
	 * halfway through a large pass must restart it from zero rather than resume behind the old
	 * context's cursor and mark early rows done unprocessed. Rotation answers a different
	 * context; restored storage carries no state; a finished pass stays finished for a day,
	 * which is when anything unreadable gets its next chance. Answers whether another page may
	 * remain.
	 */
	async #replyKeyBackfill(
		sealer: WebhookSealer | null,
		transact: <T>(fn: () => T) => T,
	): Promise<boolean> {
		const key = "replyKeyBackfill";
		const context = sealer?.currentId ?? "plaintext";
		const state = (await this.ctx.storage.get<{
			context: string;
			cursor: number;
			doneAt: number | null;
		}>(key)) as { context: string; cursor: number; doneAt: number | null } | undefined;
		const sameContext = state?.context === context;
		if (sameContext && state?.doneAt && Date.now() - state.doneAt < 24 * 60 * 60 * 1000) {
			return false;
		}
		const cursor = sameContext ? (state?.cursor ?? 0) : 0;
		const page = await maintainReplyKeys(this.#db, sealer, transact, cursor);
		if (!page.more && page.cursor === 0) {
			await this.ctx.storage.put(key, { context, cursor: 0, doneAt: Date.now() });
			return false;
		}
		if (page.cursor !== cursor || !sameContext) {
			await this.ctx.storage.put(key, { context, cursor: page.cursor, doneAt: null });
		}
		return page.more;
	}

	/**
	 * One page of the intake-key backfill, against the same durable-progress rules as the
	 * reply keys': the seal context restarts an interrupted pass rather than resuming behind
	 * another context's cursor.
	 */
	async #intakeKeyBackfill(
		sealer: WebhookSealer | null,
		transact: <T>(fn: () => T) => T,
	): Promise<boolean> {
		const key = "intakeKeyBackfill";
		const context = sealer?.currentId ?? "plaintext";
		const state = (await this.ctx.storage.get<{
			context: string;
			cursor: number;
			doneAt: number | null;
		}>(key)) as { context: string; cursor: number; doneAt: number | null } | undefined;
		const sameContext = state?.context === context;
		if (sameContext && state?.doneAt && Date.now() - state.doneAt < 24 * 60 * 60 * 1000) {
			return false;
		}
		const cursor = sameContext ? (state?.cursor ?? 0) : 0;
		const page = await maintainIntakeKeys(this.#db, sealer, transact, cursor);
		if (!page.more && page.cursor === 0) {
			await this.ctx.storage.put(key, { context, cursor: 0, doneAt: Date.now() });
			return false;
		}
		if (page.cursor !== cursor || !sameContext) {
			await this.ctx.storage.put(key, { context, cursor: page.cursor, doneAt: null });
		}
		return page.more;
	}

	/**
	 * The sealer for read paths that must not fail with the key: an invalid key answers null,
	 * so sealed rows simply never open and their operations fail closed, as they do when no key
	 * of the deployment opens them.
	 */
	async #sealerOrNull(): Promise<WebhookSealer | null> {
		try {
			return await this.#webhookSealer();
		} catch (error) {
			if (!(error instanceof SecretsKeyError)) throw error;
			if (!this.#webhookSealerErrorLogged) {
				this.#webhookSealerErrorLogged = true;
				console.error("secrets: sealing key invalid; sealed rows fail closed", {
					setting: error.setting,
				});
			}
			return null;
		}
	}

	/** Runs an admin's change to the workspace's settings in a transaction. Anyone else is refused. */
	#adminRefusal(
		member: MemberProfile,
		what: string,
	): { ok: false; reason: "forbidden"; message: string } | null {
		const profile = memberProfile.parse(member);
		this.#write(() => refreshMember(this.#db, profile, Date.now()));
		const row = activeMember(this.#db, profile.id);
		if (!row || !isAdminRole(row.role)) {
			return {
				ok: false,
				reason: "forbidden",
				message: `Only workspace admins can manage ${what}`,
			};
		}
		return null;
	}

	#transact<T>(fn: () => T): WebhookResult<T> {
		try {
			return { ok: true, value: this.ctx.storage.transactionSync(fn) };
		} catch (error) {
			if (!(error instanceof MutationRejected)) throw error;
			return { ok: false, reason: error.reason, message: error.message };
		}
	}

	#manage<T>(member: MemberProfile, fn: () => T, what = "webhooks"): WebhookResult<T> {
		const refusal = this.#adminRefusal(member, what);
		if (refusal) return refusal;
		return this.#transact(fn);
	}

	/** Runs a member's read. Anyone who is not an active member here is refused; nothing is written. */
	#read<T>(member: MemberProfile, fn: () => WebhookResult<T>): WebhookResult<T> {
		const profile = memberProfile.parse(member);
		if (!activeMember(this.#db, profile.id)) {
			return { ok: false, reason: "forbidden", message: "Not a workspace member" };
		}
		return fn();
	}

	/** Runs a person's change to their own settings in a transaction. Agents are refused. */
	#own<T>(member: MemberProfile, fn: (id: string) => T): WebhookResult<T> {
		const profile = memberProfile.parse(member);
		this.#write(() => refreshMember(this.#db, profile, Date.now()));
		const row = activeMember(this.#db, profile.id);
		if (!row || row.role === "agent") {
			return { ok: false, reason: "forbidden", message: "Agents have no notifications" };
		}
		return { ok: true, value: this.ctx.storage.transactionSync(() => fn(profile.id)) };
	}

	/** Records an admin's change to the workspace's integrations, inside its transaction. */
	#audit(
		member: MemberProfile,
		action: AuditAction,
		target: AuditTarget,
		now: number,
		detail?: AuditDetail,
	): void {
		recordAudit(this.#db, { actorId: member.id, action, target, ...(detail && { detail }) }, now);
	}

	/**
	 * Whether the workspace is moving out or has moved, so sockets get nowhere here. A freeze that
	 * has lapsed ends here, if the alarm hasn't ended it yet.
	 */
	#away(): boolean {
		if (this.#move === "sealed") return true;
		if (this.#move !== "frozen") return false;
		const until = freezeEnds(this.ctx.storage);
		if (until !== null && until > Date.now()) return true;
		thaw(this.ctx.storage);
		this.#move = null;
		this.#alarmSoon();
		return false;
	}

	/**
	 * Has the alarm run now, rather than at its next scheduled time: to send queued deliveries, to
	 * plan around a change to a team's cycles, or to plan the next email.
	 */
	#alarmSoon(): void {
		this.ctx.storage.setAlarm(Date.now()).catch((error) => {
			console.error("sync: could not schedule the alarm", error);
		});
	}

	/** Workspaces made before this key existed scheduled compaction without it: due now. */
	#compactionDue(): number {
		const row = this.#db
			.select()
			.from(schema.meta)
			.where(eq(schema.meta.key, COMPACTION_DUE_KEY))
			.get();
		return row ? Number(row.value) : 0;
	}

	/** Runs a write in a transaction, then broadcasts its ops to every live socket. */
	#write<T extends WriteResult>(fn: () => T): T {
		if (this.#move === "sealed") throw new Error(MOVING_MESSAGE);
		const result = this.ctx.storage.transactionSync(fn);
		if (result.queued || result.wake) this.#alarmSoon();
		this.#broadcast(result);
		return result;
	}

	/**
	 * Sends a write's ops to every live socket, leaving out other members' private ones. A socket
	 * none of them are for gets nothing; its next delta starts where its last one ended.
	 */
	#broadcast(result: Pick<WriteResult, "version" | "ops" | "audience">): void {
		if (result.ops.length === 0) return;
		const { audience } = result;
		const members = new Set(audience?.values());
		const shared = audience ? result.ops.filter((op) => !audience.has(op.version)) : result.ops;
		// Sockets that are up to date and get the same ops share one payload.
		const payloads = new Map<string, string>();
		for (const ws of this.ctx.getWebSockets()) {
			const state = socketState(ws);
			if (!state.live || closeIfExpired(ws, state)) continue;
			const own = members.has(state.userId);
			const ops = own
				? result.ops.filter((op) => (audience?.get(op.version) ?? state.userId) === state.userId)
				: shared;
			if (ops.length === 0) continue;
			const from = state.through + 1;
			const key = `${from}:${own ? state.userId : ""}`;
			let payload = payloads.get(key);
			if (payload === undefined) {
				payload = JSON.stringify({
					type: "delta",
					from,
					to: result.version,
					ops,
				} satisfies ServerMessage);
				payloads.set(key, payload);
			}
			trySend(ws, payload);
			ws.serializeAttachment({ ...state, through: result.version } satisfies SocketState);
		}
	}
}

function socketState(ws: WebSocket): SocketState {
	return ws.deserializeAttachment() as SocketState;
}

/**
 * Closes a socket whose session has run out, so it neither sends nor hears anything more. The
 * client then asks the gateway whether its cookie still works: a session Better Auth has extended
 * since reconnects, and one that has ended signs in again.
 */
function closeIfExpired(ws: WebSocket, state: SocketState): boolean {
	if (state.expiresAt > Date.now()) return false;
	try {
		ws.close(CloseCode.SessionEnded, "Session expired");
	} catch {
		// Already closing.
	}
	return true;
}

function send(ws: WebSocket, message: ServerMessage): void {
	trySend(ws, JSON.stringify(message));
}

function trySend(ws: WebSocket, payload: string): void {
	try {
		ws.send(payload);
	} catch {
		// The socket is closing; the client will catch up after reconnecting.
	}
}

function parseJson(text: string | null): unknown {
	if (text === null) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
