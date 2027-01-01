import type {
	Activity,
	Comment,
	Cycle,
	Entities,
	EntityName,
	InboxItem,
	Issue,
	IssueRelation,
	IssueTemplate,
	Label,
	Member,
	Project,
	ProjectUpdate,
	Proposal,
	PullRequest,
	SavedView,
	Subscription,
	SyncedIssue,
	Team,
} from "./domain";
import type { HelloMessage } from "./messages-schema";
import type { MutationInput } from "./mutations";
import type { Rule, RuleLog } from "./rules";
import type { Signal, Source } from "./sources";
import type { WorkflowStatus } from "./statuses";

/** Bump on any breaking change to messages or entity shapes. */
export const PROTOCOL_VERSION = 39;

/**
 * How long the server remembers that a mutation id was applied. A resend within this time is
 * recognized and applies nothing; after it, the id is forgotten and the mutation would apply again.
 */
export const MUTATION_ID_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Plain-text keepalive. The server answers `"pong"` without waking a hibernated Durable Object. */
export const PING = "ping";
export const PONG = "pong";

/** WebSocket close codes used by the sync server (4000-4999 is reserved for applications). */
export const CloseCode = {
	/** Client and server speak different protocol versions; the client should reload. */
	ProtocolMismatch: 4001,
	/** The user is no longer a member of the workspace. */
	Forbidden: 4003,
	/**
	 * The session the socket was opened with has ended: signed out, revoked or expired. The client
	 * asks the gateway whether its current cookie still works, then reconnects or asks for a sign-in.
	 */
	SessionEnded: 4401,
	/** The client sent a message that is not valid protocol. */
	InvalidMessage: 4400,
} as const;

// Client -> server. The schemas live in messages-schema.ts, so the browser loads no Zod for the
// constants here.

export type MutateMessage = { type: "mutate"; id: string; mutation: MutationInput };
export type ClientMessage = HelloMessage | MutateMessage;

// Server -> client

export type Op = {
	[E in EntityName]: { version: number; entity: E; id: string } & (
		| { op: "put"; data: Entities[E] }
		| { op: "delete" }
	);
}[EntityName];

/**
 * Why a mutation was refused. `expired` never comes from the server: the client gives it to a
 * mutation it kept too long to send safely ({@link MUTATION_ID_RETENTION_MS}).
 */
export const REJECT_REASONS = ["invalid", "forbidden", "not_found", "conflict", "expired"] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/**
 * What a refusal says when the server failed on a mutation every time it was sent, so the fault is
 * the server's and not the change's. Its reason is `invalid`, which every client knows.
 */
export const CHANGE_FAILED_MESSAGE =
	"The server could not save this after several tries. Try again later, and if it keeps failing, tell whoever runs this server";

export type ServerMessage =
	/**
	 * The versions `from` through `to`, both included, and the ops among them meant for this
	 * client, in ascending order: other members' private ops are left out, so a delta can hold
	 * fewer ops than versions, or none. Each delta on a socket starts where the one before ended.
	 * Sent for catch-up after `hello` and live after writes.
	 */
	| { type: "delta"; from: number; to: number; ops: Op[] }
	/** Catch-up is complete; the client is live at `version`. */
	| { type: "ready"; version: number }
	/** The mutation was applied at `version`. Its ops arrive in a `delta` before this message. */
	| { type: "ack"; id: string; version: number }
	/** The mutation was not applied. The client should drop it and roll back its optimistic effect. */
	| { type: "reject"; id: string; reason: RejectReason; message?: string }
	/** The client's state cannot be caught up incrementally; it must fetch a fresh snapshot. */
	| { type: "reset" };

/**
 * Full workspace state as one member sees it, served over HTTP so it can be compressed and
 * fetched in parallel.
 */
export interface Snapshot {
	version: number;
	teams: Team[];
	/** Every team's statuses, removed ones included, so history still names them. */
	statuses: WorkflowStatus[];
	/** Live issues, archived ones slimmed to `ARCHIVED_ISSUE_FIELDS`. */
	issues: SyncedIssue[];
	labels: Label[];
	projects: Project[];
	/** The updates of live projects. */
	projectUpdates: ProjectUpdate[];
	cycles: Cycle[];
	/** Comments, activity and open proposals of live issues that are not archived. */
	comments: Comment[];
	activities: Activity[];
	proposals: Proposal[];
	/** Relations between live issues. */
	relations: IssueRelation[];
	/** Every saved view, personal ones included. */
	views: SavedView[];
	/** Every team's issue templates. */
	templates: IssueTemplate[];
	members: Member[];
	/** The member's own subscriptions and inbox, of live issues; nobody else's. */
	subscriptions: Subscription[];
	inbox: InboxItem[];
	/** Pull requests linked to live issues that are not archived. */
	pullRequests: PullRequest[];
	sources: Source[];
	signals: Signal[];
	/** The workspace's rules and their logs. */
	rules: Rule[];
	ruleLogs: RuleLog[];
}

/** Where each entity's rows live in a snapshot. */
export const SNAPSHOT_KEYS = {
	team: "teams",
	status: "statuses",
	issue: "issues",
	label: "labels",
	project: "projects",
	projectUpdate: "projectUpdates",
	cycle: "cycles",
	comment: "comments",
	activity: "activities",
	proposal: "proposals",
	relation: "relations",
	view: "views",
	template: "templates",
	member: "members",
	subscription: "subscriptions",
	inbox: "inbox",
	pullRequest: "pullRequests",
	source: "sources",
	signal: "signals",
	rule: "rules",
	ruleLog: "ruleLogs",
} as const satisfies { [E in EntityName]: Exclude<keyof Snapshot, "version"> };

// Reads over HTTP, beside the snapshot. Replicas hold an archived issue slim; these bring the
// rest of it from the server when there is a connection, for a page or an export, and are never
// written into a replica. They are additions, so clients that do not ask for them are unaffected.

/**
 * The most archived issues one page of `GET /api/sync/:slug/archive` holds. A page also ends once
 * its issues, comments and history come to about `ARCHIVE_PAGE_BUDGET` characters of JSON, so an
 * archive of any size stays well under the Durable Object's RPC limit and the Worker's memory.
 */
export const ARCHIVE_PAGE_SIZE = 200;
export const ARCHIVE_PAGE_BUDGET = 4 * 1024 * 1024;

/**
 * A live issue whole, as the server holds it, with its comments and history (oldest first), its
 * open proposals and the pull requests that mention it. For an archived issue's page.
 */
export interface IssueDetails {
	issue: Issue;
	comments: Comment[];
	activities: Activity[];
	proposals: Proposal[];
	pullRequests: PullRequest[];
}

/**
 * Archived issues whole, by team and number, with their comments and history, all in one answer:
 * what v0.21.0 reads for an export. Kept as it was for that build; newer clients read pages.
 */
export interface ArchivedIssues {
	issues: Issue[];
	comments: Comment[];
	activities: Activity[];
}

/**
 * One page of archived issues, by id. `next` is the cursor for the page after, and null on the
 * last. An issue archived while the pages are read may be on none of them, and one restored and
 * archived again may be on two: a reader dedupes by id and asks for any it still misses.
 */
export interface ArchivedIssuesPage extends ArchivedIssues {
	/** Present on every page: absent, the answer is not a page (an older server's, say). */
	next: string | null;
}
