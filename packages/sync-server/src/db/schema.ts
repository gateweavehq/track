/**
 * Storage for a single workspace. Each workspace is one Durable Object with its own SQLite
 * database, so no table needs a workspace column.
 */
import {
	type ActivityChange,
	type ActivitySource,
	type AgentChangeKind,
	type AuditAction,
	type AuditDetail,
	type AuditTargetType,
	type CommentRouting,
	type CommentVia,
	type CycleSettings,
	ENTITY_NAMES,
	type InboxEvent,
	ISSUE_LAYOUTS,
	type IssueDisplay,
	type IssueFilters,
	type IssuePriority,
	MEMBER_ROLES,
	type NotificationKind,
	type NotificationLevel,
	PROJECT_HEALTHS,
	PROJECT_STATUSES,
	type ProposedChange,
	PULL_REQUEST_STATES,
	RELATION_TYPES,
	RULE_LOG_KINDS,
	RUN_EXECUTORS,
	RUN_WAIT_REASONS,
	type RuleAction,
	type RuleCondition,
	type RuleTrigger,
	SIGNAL_KINDS,
	SIGNAL_SEVERITIES,
	SIGNAL_STORED_STATES,
	SOURCE_PRODUCTS,
	SOURCE_THRESHOLDS,
	STATUS_CATEGORIES,
	type TemplateRepeat,
	type WebhookDelivery,
	type WebhookEventType,
	WORK_RUN_EXECUTORS,
} from "@gateweave/track-protocol";
import { sql } from "drizzle-orm";
import {
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

/** Which write last touched a field. Used to detect concurrent edits to the same field. */
export interface FieldStamp {
	version: number;
	clientId: string;
}

export const teams = sqliteTable(
	"teams",
	{
		id: text("id").primaryKey(),
		key: text("key").notNull().unique(),
		name: text("name").notNull(),
		cycles: text("cycles", { mode: "json" }).$type<CycleSettings>(),
		/** The team's IANA time zone; null where nobody has set one. */
		timeZone: text("time_zone"),
		archiveAfterMonths: integer("archive_after_months"),
		closeAfterMonths: integer("close_after_months"),
		/** The secret in the link to the team's public request form, sealed where the deployment
		 * seals; null while the form is off. */
		intakeFormKey: text("intake_form_key").unique(),
		/** The secret in the team's intake email address, sealed likewise; null while it is off. */
		intakeEmailKey: text("intake_email_key").unique(),
		/** SHA-256 of the form key in hex: what a presented key looks its team up by, so the row's
		 * envelope never opens on a request's path. Null until the backfill reaches the row. */
		intakeFormKeyHash: text("intake_form_key_hash"),
		/** SHA-256 of the email key in hex, the same way. */
		intakeEmailKeyHash: text("intake_email_key_hash"),
		/** Who hears of each new request in the team's intake, by user id. */
		intakeFollowers: text("intake_followers", { mode: "json" })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		issueCounter: integer("issue_counter").notNull().default(0),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		uniqueIndex("teams_intake_form_key_hash_idx").on(table.intakeFormKeyHash),
		uniqueIndex("teams_intake_email_key_hash_idx").on(table.intakeEmailKeyHash),
	],
);

/**
 * Each team's statuses, keyed by team and key (see `statusId`). Removed ones keep their row, so
 * history still names them and their key is never used again in the team.
 */
export const statuses = sqliteTable(
	"statuses",
	{
		id: text("id").primaryKey(),
		teamId: text("team_id")
			.notNull()
			.references(() => teams.id),
		key: text("key").notNull(),
		name: text("name").notNull(),
		category: text("category", { enum: STATUS_CATEGORIES }).notNull(),
		color: text("color"),
		sortOrder: text("sort_order").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		removedAt: integer("removed_at"),
	},
	(table) => [uniqueIndex("statuses_team_key_idx").on(table.teamId, table.key)],
);

export const issues = sqliteTable(
	"issues",
	{
		id: text("id").primaryKey(),
		teamId: text("team_id")
			.notNull()
			.references(() => teams.id),
		number: integer("number").notNull(),
		title: text("title").notNull(),
		description: text("description"),
		/** The key of one of the team's statuses. */
		status: text("status").notNull(),
		priority: integer("priority").$type<IssuePriority>().notNull(),
		assigneeId: text("assignee_id"),
		projectId: text("project_id"),
		cycleId: text("cycle_id"),
		parentId: text("parent_id"),
		startDate: text("start_date"),
		dueDate: text("due_date"),
		estimate: integer("estimate"),
		creatorId: text("creator_id").notNull(),
		labelIds: text("label_ids", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
		sortOrder: text("sort_order").notNull(),
		version: integer("version").notNull(),
		fieldStamps: text("field_stamps", { mode: "json" })
			.$type<Record<string, FieldStamp>>()
			.notNull()
			.default(sql`'{}'`),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		/** When a closed issue was archived; reopening it clears this. */
		archivedAt: integer("archived_at"),
		/** A request waiting in its team's intake, until a person accepts or declines it. */
		intake: integer("intake", { mode: "boolean" }).notNull().default(false),
		deletedAt: integer("deleted_at"),
	},
	(table) => [
		uniqueIndex("issues_team_number_idx").on(table.teamId, table.number),
		index("issues_project_idx").on(table.projectId),
		index("issues_cycle_idx").on(table.cycleId),
		index("issues_parent_idx").on(table.parentId),
		index("issues_due_idx").on(table.dueDate),
	],
);

/** Deleted labels keep their row, like issues, but are removed from every issue. */
export const labels = sqliteTable("labels", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	color: text("color").notNull(),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
	deletedAt: integer("deleted_at"),
});

/** Deleted projects keep their row, like labels, but are cleared from every issue. */
export const projects = sqliteTable("projects", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	description: text("description"),
	status: text("status", { enum: PROJECT_STATUSES }).notNull(),
	leadId: text("lead_id"),
	targetDate: text("target_date"),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
	deletedAt: integer("deleted_at"),
});

/** Posts on how projects are going. Deleting a project deletes its updates. */
export const projectUpdates = sqliteTable(
	"project_updates",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id),
		authorId: text("author_id").notNull(),
		health: text("health", { enum: PROJECT_HEALTHS }).notNull(),
		body: text("body").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		deletedAt: integer("deleted_at"),
	},
	(table) => [index("project_updates_project_idx").on(table.projectId)],
);

/**
 * Teams' cycles, which the server schedules. Completed cycles stay. One that never started is
 * deleted when its team turns cycles off, leaving no row, like a relation.
 */
export const cycles = sqliteTable(
	"cycles",
	{
		id: text("id").primaryKey(),
		teamId: text("team_id")
			.notNull()
			.references(() => teams.id),
		number: integer("number").notNull(),
		name: text("name"),
		startsOn: text("starts_on").notNull(),
		endsOn: text("ends_on").notNull(),
		completedAt: integer("completed_at"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [uniqueIndex("cycles_team_number_idx").on(table.teamId, table.number)],
);

/** Deleted comments keep their row, like issues. A deleted issue's comments go with it. */
export const comments = sqliteTable(
	"comments",
	{
		id: text("id").primaryKey(),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id),
		authorId: text("author_id").notNull(),
		body: text("body").notNull(),
		/** Immutable delivery metadata. Old comments and ordinary chat have none. */
		routing: text("routing", { mode: "json" }).$type<CommentRouting>(),
		/** How it was written; null before this was recorded, and for the server's and imports'. */
		via: text("via").$type<CommentVia>(),
		/** When an answer or a replacement first closed this request, for replicas. */
		closedAt: integer("closed_at"),
		// The body hash at creation. Subsequent edits do not change it.
		idempotencyFingerprint: text("idempotency_fingerprint"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		deletedAt: integer("deleted_at"),
	},
	(table) => [
		index("comments_issue_idx").on(table.issueId),
		// Keep ordinary comment history out of waiting and resolution scans.
		index("comments_routed_idx").on(table.id).where(sql`${table.routing} IS NOT NULL`),
	],
);

export type ActivityUndo =
	| { mutationId: string; until: number; version?: number; group?: string }
	| { undoOfActivityId: string };

/**
 * Issue history. Entries are written by issue mutations, rewritten when a later change merges
 * into them, and deleted when a change undoes them. Insertion order (rowid) finds the latest.
 */
export const activities = sqliteTable(
	"activities",
	{
		id: text("id").primaryKey(),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id),
		actorId: text("actor_id").notNull(),
		change: text("change", { mode: "json" }).$type<ActivityChange>().notNull(),
		proposedBy: text("proposed_by"),
		source: text("source", { mode: "json" }).$type<ActivitySource>(),
		undo: text("undo", { mode: "json" }).$type<ActivityUndo>(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [index("activities_issue_idx").on(table.issueId)],
);

/**
 * Links between issues. Unlike most rows, a relation leaves no row behind: deleting it, or either of
 * its issues, removes it, and the history of both issues keeps the record.
 */
export const relations = sqliteTable(
	"relations",
	{
		id: text("id").primaryKey(),
		type: text("type", { enum: RELATION_TYPES }).notNull(),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id),
		relatedIssueId: text("related_issue_id")
			.notNull()
			.references(() => issues.id),
		creatorId: text("creator_id").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [
		index("relations_issue_idx").on(table.issueId),
		index("relations_related_issue_idx").on(table.relatedIssueId),
	],
);

/**
 * Agents' proposals. Decided ones keep their row, as the record of who decided, but leave
 * clients. A deleted issue's proposals go with it, like its comments.
 */
export const proposals = sqliteTable(
	"proposals",
	{
		id: text("id").primaryKey(),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id),
		agentId: text("agent_id").notNull(),
		change: text("change", { mode: "json" }).$type<ProposedChange>().notNull(),
		status: text("status", { enum: ["open", "accepted", "dismissed"] }).notNull(),
		decidedBy: text("decided_by"),
		decidedAt: integer("decided_at"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [index("proposals_issue_idx").on(table.issueId, table.status)],
);

/**
 * Replica of workspace membership. The app worker owns membership and pushes changes here.
 * `proposes` is the workspace's own: admins set it with `agent.update`, and pushes leave it be.
 */
/** Saved views. Deleting one removes its row; nothing refers to a view. */
export const views = sqliteTable("views", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	ownerId: text("owner_id"),
	layout: text("layout", { enum: ISSUE_LAYOUTS }).notNull(),
	filters: text("filters", { mode: "json" }).$type<IssueFilters>().notNull(),
	display: text("display", { mode: "json" }).$type<IssueDisplay>(),
	creatorId: text("creator_id").notNull(),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

/** Each team's starting points for new issues. Deleting one removes its row. */
export const templates = sqliteTable(
	"templates",
	{
		id: text("id").primaryKey(),
		teamId: text("team_id")
			.notNull()
			.references(() => teams.id),
		name: text("name").notNull(),
		title: text("title").notNull(),
		description: text("description"),
		priority: integer("priority").$type<IssuePriority>().notNull(),
		labelIds: text("label_ids", { mode: "json" }).$type<string[]>().notNull(),
		assigneeId: text("assignee_id"),
		repeat: text("repeat", { mode: "json" }).$type<TemplateRepeat>(),
		/** The day of its next issue, in the schedule's time zone. */
		nextOn: text("next_on"),
		/** The day it last made an issue, so a changed schedule does not make a second that day. */
		repeatedOn: text("repeated_on"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [index("templates_team_idx").on(table.teamId)],
);

export const members = sqliteTable("members", {
	userId: text("user_id").primaryKey(),
	name: text("name").notNull(),
	email: text("email").notNull(),
	image: text("image"),
	role: text("role", { enum: MEMBER_ROLES }).notNull(),
	proposes: text("proposes", { mode: "json" })
		.$type<AgentChangeKind[]>()
		.notNull()
		.default(sql`'[]'`),
	removedAt: integer("removed_at"),
});

/**
 * Members' subscriptions to issues. Private: their ops and rows go to the member alone. A deleted
 * issue's subscriptions go with it.
 */
export const subscriptions = sqliteTable(
	"subscriptions",
	{
		id: text("id").primaryKey(),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id),
		memberId: text("member_id").notNull(),
		subscribed: integer("subscribed", { mode: "boolean" }).notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		index("subscriptions_issue_idx").on(table.issueId),
		index("subscriptions_member_idx").on(table.memberId),
	],
);

/** Members' inboxes, one item per member and issue. Private, like subscriptions. */
export const inboxItems = sqliteTable(
	"inbox_items",
	{
		id: text("id").primaryKey(),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id),
		memberId: text("member_id").notNull(),
		event: text("event", { mode: "json" }).$type<InboxEvent>().notNull(),
		actorId: text("actor_id").notNull(),
		unread: integer("unread").notNull(),
		updatedAt: integer("updated_at").notNull(),
		snoozedUntil: integer("snoozed_until"),
		archivedAt: integer("archived_at"),
		/**
		 * When the item is to be emailed, if news the member wants by email is waiting. Reading,
		 * archiving or snoozing it clears this. Never sent to clients.
		 */
		emailAt: integer("email_at"),
		/**
		 * When the item is to be pushed to the member's devices: news they want by email is pushed
		 * as it happens. The alarm clears it as it takes it, and so do reading, archiving or
		 * snoozing. Never sent to clients.
		 */
		pushAt: integer("push_at"),
	},
	(table) => [
		index("inbox_items_issue_idx").on(table.issueId),
		index("inbox_items_member_idx").on(table.memberId),
		index("inbox_items_email_idx").on(table.emailAt),
		index("inbox_items_push_idx").on(table.pushAt),
	],
);

/**
 * Members' choices of what reaches their inbox and email, and when they were last emailed. A
 * member without a row has the defaults. Private, and never sent to clients: settings read them
 * over RPC.
 */
export const notificationSettings = sqliteTable("notification_settings", {
	memberId: text("member_id").primaryKey(),
	/** The kinds they changed. The rest follow the defaults, which new kinds start from too. */
	levels: text("levels", { mode: "json" })
		.$type<Partial<Record<NotificationKind, NotificationLevel>>>()
		.notNull(),
	emailedAt: integer("emailed_at"),
	updatedAt: integer("updated_at").notNull(),
});

/**
 * The due-date reminders Track sent: one per issue, for the due date it reminded of, so an issue
 * reminds once per date. Never sent to clients.
 */
export const dueReminders = sqliteTable("due_reminders", {
	issueId: text("issue_id").primaryKey(),
	dueOn: text("due_on").notNull(),
	sentAt: integer("sent_at").notNull(),
});

/**
 * Who filed a request through a team's form or email address, when they left an address, so
 * they can be told once a person decides on it. Never sent to clients: the address is the
 * requester's, though the request's description names it too. A row goes once they are told.
 */
export const requesters = sqliteTable(
	"requesters",
	{
		issueId: text("issue_id").primaryKey(),
		/** The workspace, as the gateway that filed the request named it, for the email to name. */
		workspaceId: text("workspace_id").notNull(),
		email: text("email").notNull(),
		/** A decision waiting to be emailed, or null while there is none. */
		notice: text("notice", { enum: ["accepted", "declined"] }),
		/** The reply that came with a decline, as Markdown. */
		reply: text("reply"),
		/**
		 * The secret in the address the decision is sent with, where the requester's reply becomes a
		 * comment on the request. Made when the decision is first emailed.
		 */
		replyKey: text("reply_key").unique(),
		/**
		 * SHA-256 of the key in hex: a presented key finds its row on the index without opening
		 * every seal in the workspace. Null until the row is backfilled, which the wake pass does.
		 */
		replyKeyHash: text("reply_key_hash"),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [index("requesters_reply_key_hash_idx").on(table.replyKeyHash)],
);

/** Ordered log of every change. `version` is the workspace-wide sequence number. */
export const oplog = sqliteTable("oplog", {
	version: integer("version").primaryKey(),
	entity: text("entity", { enum: ENTITY_NAMES }).notNull(),
	entityId: text("entity_id").notNull(),
	op: text("op", { enum: ["put", "delete"] }).notNull(),
	data: text("data", { mode: "json" }).$type<unknown>(),
	actorId: text("actor_id"),
	/** The only member a private op is for; null for ops every member gets. */
	audience: text("audience"),
	/** A row sent again for replicas alone: not a change for the public change feed. */
	quiet: integer("quiet", { mode: "boolean" }),
	at: integer("at").notNull(),
});

/** Mutations already applied, so client retries are idempotent. Pruned with the oplog. */
export const appliedMutations = sqliteTable(
	"applied_mutations",
	{
		id: text("id").primaryKey(),
		clientId: text("client_id").notNull(),
		version: integer("version").notNull(),
		at: integer("at").notNull(),
	},
	(table) => [index("applied_mutations_at_idx").on(table.at)],
);

interface AgentIssueEdit {
	/** The direct issue write's version. Its client id is in applied_mutations. */
	version: number;
	// Older rows omit previousStamp. Null records a field with no prior stamp.
	priority?: { before: IssuePriority; after: IssuePriority; previousStamp?: FieldStamp | null };
	estimate?: { before: number | null; after: number | null; previousStamp?: FieldStamp | null };
	title?: { before: string; after: string; previousStamp?: FieldStamp | null };
}

/** Direct edits by an agent member, retained for as long as the mutation id. */
export const agentIssueEdits = sqliteTable("agent_issue_edits", {
	mutationId: text("mutation_id")
		.primaryKey()
		.references(() => appliedMutations.id, { onDelete: "cascade" }),
	agentMemberId: text("agent_member_id").notNull(),
	issueId: text("issue_id").notNull(),
	edit: text("edit", { mode: "json" }).$type<AgentIssueEdit>().notNull(),
});

export const meta = sqliteTable("meta", {
	key: text("key").primaryKey(),
	value: text("value").notNull(),
});

/** Subscriptions to the workspace's events. Admins manage them; see `webhooks.ts`. */
export const webhooks = sqliteTable("webhooks", {
	id: text("id").primaryKey(),
	url: text("url").notNull(),
	events: text("events", { mode: "json" }).$type<WebhookEventType[]>().notNull(),
	teamId: text("team_id"),
	agentId: text("agent_id"),
	/** `whsec_` and base64 when unsealed, or the deployment-sealed form of it. */
	secret: text("secret").notNull(),
	/** The plaintext secret's first characters, kept apart so the sealed secret stays hidden. */
	secretStart: text("secret_start"),
	active: integer("active", { mode: "boolean" }).notNull(),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

/**
 * Pull requests that mention the workspace's issues, as GitHub connections report them. A pull
 * request that mentions none is not kept.
 */
export const pullRequests = sqliteTable("pull_requests", {
	id: text("id").primaryKey(),
	repository: text("repository").notNull(),
	number: integer("number").notNull(),
	title: text("title").notNull(),
	url: text("url").notNull(),
	state: text("state", { enum: PULL_REQUEST_STATES }).notNull(),
	branch: text("branch").notNull(),
	/** The head commit's SHA, so a review can name the exact revision it judged. Null on rows written before this column. */
	revision: text("revision"),
	author: text("author"),
	issueIds: text("issue_ids", { mode: "json" }).$type<string[]>().notNull(),
	closingIssueIds: text("closing_issue_ids", { mode: "json" }).$type<string[]>().notNull(),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

/** Webhooks on GitHub that report to the workspace. The secret checks each delivery. */
export const githubConnections = sqliteTable("github_connections", {
	id: text("id").primaryKey(),
	secret: text("secret").notNull(),
	createdBy: text("created_by").notNull(),
	createdAt: integer("created_at").notNull(),
	lastDeliveryAt: integer("last_delivery_at"),
	lastEvent: text("last_event"),
	lastRepository: text("last_repository"),
	/**
	 * The GitHub App installation it stands for, whose deliveries are signed with the app's
	 * secret rather than `secret`, which is then empty. Null for a webhook an admin added.
	 */
	installationId: text("installation_id"),
	/** The account the app was installed on, such as `acme`. */
	installationAccount: text("installation_account"),
});

/**
 * The webhooks' outbox. A change queues its deliveries in its own transaction, so none is lost,
 * and the alarm sends them. Finished deliveries are kept a while, for settings to show.
 */
export const webhookDeliveries = sqliteTable(
	"webhook_deliveries",
	{
		id: text("id").primaryKey(),
		webhookId: text("webhook_id")
			.notNull()
			.references(() => webhooks.id),
		event: text("event").$type<WebhookDelivery["event"]>().notNull(),
		/** The exact body, which the signature covers. Empty once the delivery is finished. */
		payload: text("payload").notNull(),
		status: text("status", { enum: ["pending", "delivered", "failed"] }).notNull(),
		attempts: integer("attempts").notNull().default(0),
		nextAttemptAt: integer("next_attempt_at"),
		responseStatus: integer("response_status"),
		error: text("error"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		index("webhook_deliveries_due_idx").on(table.status, table.nextAttemptAt),
		index("webhook_deliveries_webhook_idx").on(table.webhookId, table.createdAt),
	],
);

/**
 * The audit log (audit.ts): who changed who belongs to the workspace and how it is set up. Rows are
 * only added, and pruned after a year. Members are kept by id and named when the log is read, so a
 * person who deletes their account is named as such.
 */
export const auditEvents = sqliteTable(
	"audit_events",
	{
		id: integer("id").primaryKey(),
		at: integer("at").notNull(),
		/** The member who did it, or null for Track itself. */
		actorId: text("actor_id"),
		action: text("action").$type<AuditAction>().notNull(),
		targetType: text("target_type").$type<AuditTargetType>().notNull(),
		targetId: text("target_id"),
		/** Taken at the time, for what may be gone later: a team's name, a webhook's host. */
		targetLabel: text("target_label"),
		detail: text("detail", { mode: "json" }).$type<AuditDetail>().notNull(),
	},
	(table) => [index("audit_events_at_idx").on(table.at)],
);

export type TeamRow = typeof teams.$inferSelect;
export type StatusRow = typeof statuses.$inferSelect;
export type IssueRow = typeof issues.$inferSelect;
export type LabelRow = typeof labels.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
export type ProjectUpdateRow = typeof projectUpdates.$inferSelect;
export type CycleRow = typeof cycles.$inferSelect;
export type CommentRow = typeof comments.$inferSelect;
export type ActivityRow = typeof activities.$inferSelect;
export type ProposalRow = typeof proposals.$inferSelect;
export type RelationRow = typeof relations.$inferSelect;
export type ViewRow = typeof views.$inferSelect;
export type TemplateRow = typeof templates.$inferSelect;
export type MemberRow = typeof members.$inferSelect;
export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type InboxItemRow = typeof inboxItems.$inferSelect;
export type NotificationSettingsRow = typeof notificationSettings.$inferSelect;
export type PullRequestRow = typeof pullRequests.$inferSelect;
export type GitHubConnectionRow = typeof githubConnections.$inferSelect;
export type WebhookRow = typeof webhooks.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;
export type AuditEventRow = typeof auditEvents.$inferSelect;

/**
 * Issues whose respondent-supplied content must never leave through outbound webhooks. The row
 * has no cascade: deleting the issue must not widen what later payloads disclose.
 */
export const outboundExcludedIssues = sqliteTable("outbound_excluded_issues", {
	issueId: text("issue_id").primaryKey(),
});

/**
 * Whether the workspace's hold state is known at all. A migrated workspace starts without
 * this row: holds are unknown until one deliberate human initialization, reconciled against
 * existing sources, writes it — and unknown is not empty, so the read stays silent until then.
 */
export const holdState = sqliteTable("hold_state", {
	id: text("id").primaryKey(),
	initializedBy: text("initialized_by").notNull(),
	initializedAt: integer("initialized_at").notNull(),
});

/**
 * A workspace-wide operational hold — a release or an incident — as a human owner or admin
 * declared it. Rows never update or delete: clearing writes `clearedAt`/`clearedBy`, so what
 * was held and when stays auditable forever, and an empty active set is a positive statement,
 * never the absence of one. No expiry: a hold is live-declared state, not evidence.
 */
export const holds = sqliteTable(
	"holds",
	{
		id: text("id").primaryKey(),
		label: text("label").notNull(),
		kind: text("kind", { enum: ["release", "incident"] }).notNull(),
		createdBy: text("created_by").notNull(),
		createdAt: integer("created_at").notNull(),
		clearedAt: integer("cleared_at"),
		clearedBy: text("cleared_by"),
	},
	(table) => [
		uniqueIndex("holds_active_label_idx").on(table.label).where(sql`${table.clearedAt} IS NULL`),
	],
);

/**
 * A human owner or admin's approval of one exact issue revision, for one lane and binding.
 * The row is the durable evidence: who approved, what they saw, until when, and who revoked.
 * No cascade and no update of the pin: an edit to the issue does not touch the row — the
 * reader compares `issueVersion` with the issue's current version, and a stale approval fails
 * closed. Approving again supersedes the active row for the same triple, which keeps its
 * evidence with `revokedAt`/`revokedBy` set.
 */
export const issueApprovals = sqliteTable(
	"issue_approvals",
	{
		id: text("id").primaryKey(),
		issueId: text("issue_id").notNull(),
		issueVersion: integer("issue_version").notNull(),
		lane: text("lane").notNull(),
		bindingId: text("binding_id").notNull(),
		approvedBy: text("approved_by").notNull(),
		createdAt: integer("created_at").notNull(),
		expiresAt: integer("expires_at").notNull(),
		revokedAt: integer("revoked_at"),
		revokedBy: text("revoked_by"),
		consumedAt: integer("consumed_at"),
		consumedBy: text("consumed_by"),
		receiptId: text("receipt_id"),
		receiptIssuer: text("receipt_issuer"),
		receiptAudience: text("receipt_audience"),
		receiptActionHash: text("receipt_action_hash"),
		receiptIssuedAt: integer("receipt_issued_at"),
		receiptExpiresAt: integer("receipt_expires_at"),
	},
	(table) => [
		uniqueIndex("issue_approvals_active_idx")
			.on(table.issueId, table.lane, table.bindingId)
			.where(sql`${table.revokedAt} IS NULL`),
		uniqueIndex("issue_approvals_receipt_idx").on(table.receiptId),
		index("issue_approvals_issue_idx").on(table.issueId),
	],
);

/**
 * A source's exclusive authority to file feedback. The generation is random and immutable; a
 * retarget revokes this row and adds another. No cascade: receipts for a removed source must
 * still prove what they accepted, and an old generation must stay refused.
 */
export const feedbackGrants = sqliteTable(
	"feedback_grants",
	{
		generation: text("generation").primaryKey(),
		sourceId: text("source_id").notNull(),
		teamId: text("team_id").notNull(),
		title: text("title").notNull(),
		createdAt: integer("created_at").notNull(),
		revokedAt: integer("revoked_at"),
	},
	(table) => [
		uniqueIndex("feedback_grants_source_active_idx")
			.on(table.sourceId)
			.where(sql`${table.revokedAt} IS NULL`),
	],
);

/**
 * The minimum proof of one feedback delivery. It carries no respondent text: the projection's
 * SHA-256 distinguishes an exact retry from a different payload under the same delivery id.
 * No cascade: the receipt must outlive its issue and source through the retry grace period.
 */
export const feedbackReceipts = sqliteTable(
	"feedback_receipts",
	{
		generation: text("generation").notNull(),
		deliveryId: text("delivery_id").notNull(),
		projectionHash: text("projection_hash").notNull(),
		issueId: text("issue_id").notNull(),
		firstAt: integer("first_at").notNull(),
		lastAt: integer("last_at").notNull(),
		expiresAt: integer("expires_at").notNull(),
	},
	(table) => [
		uniqueIndex("feedback_receipts_delivery_idx").on(table.generation, table.deliveryId),
		index("feedback_receipts_expiry_idx").on(table.expiresAt),
	],
);

export type FeedbackGrantRow = typeof feedbackGrants.$inferSelect;
export type FeedbackReceiptRow = typeof feedbackReceipts.$inferSelect;

export const sources = sqliteTable("sources", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	product: text("product", { enum: SOURCE_PRODUCTS }).notNull(),
	teamId: text("team_id")
		.notNull()
		.references(() => teams.id),
	assigneeId: text("assignee_id"),
	lowestSeverity: text("lowest_severity", { enum: SOURCE_THRESHOLDS }).notNull(),
	closeWhenCleared: integer("close_when_cleared", { mode: "boolean" }).notNull(),
	linkOrigins: text("link_origins", { mode: "json" }).$type<string[]>().notNull(),
	paused: integer("paused", { mode: "boolean" }).notNull().default(false),
	removing: integer("removing", { mode: "boolean" }).notNull().default(false),
	lastHeardAt: integer("last_heard_at"),
	callTimes: text("call_times", { mode: "json" }).$type<number[]>().notNull().default(sql`'[]'`),
	usage: text("usage", { mode: "json" })
		.$type<
			Array<{
				at: number;
				bytes: number;
				filed: boolean;
				assigned: boolean;
				reopened: string | null;
			}>
		>()
		.notNull()
		.default(sql`'[]'`),
	lastRefusedAt: integer("last_refused_at"),
});

export const signals = sqliteTable(
	"signals",
	{
		id: text("id").primaryKey(),
		sourceId: text("source_id")
			.notNull()
			.references(() => sources.id),
		kind: text("kind", { enum: SIGNAL_KINDS }).notNull().default("alert"),
		key: text("key").notNull(),
		type: text("type"),
		subject: text("subject"),
		severity: text("severity", { enum: SIGNAL_SEVERITIES }).notNull(),
		state: text("state", { enum: SIGNAL_STORED_STATES }).notNull(),
		url: text("url"),
		issueId: text("issue_id"),
		reopens: integer("reopens").notNull().default(0),
		agentReopens: text("agent_reopens", { mode: "json" })
			.$type<number[]>()
			.notNull()
			.default(sql`'[]'`),
		assignStamp: integer("assign_stamp"),
		firstAt: integer("first_at").notNull(),
		changedAt: integer("changed_at").notNull(),
		lastSentAt: integer("last_sent_at").notNull(),
		clearedAt: integer("cleared_at"),
		progress: text("progress"),
		startedAt: integer("started_at"),
		endedAt: integer("ended_at"),
		executor: text("executor", { enum: RUN_EXECUTORS }),
		agentName: text("agent_name"),
		waitReason: text("wait_reason", { enum: RUN_WAIT_REASONS }),
		waitDetail: text("wait_detail"),
		lastContactAt: integer("last_contact_at"),
		// A scoped attempt's number within its work run request; null for every other signal.
		attemptNo: integer("attempt_no"),
		// A scoped attempt's repository, from its registration; null for every other signal.
		repository: text("repository"),
	},
	(table) => [
		uniqueIndex("signals_source_kind_key_idx").on(table.sourceId, table.kind, table.key),
		index("signals_issue_idx").on(table.issueId),
		index("signals_retention_idx").on(table.state, table.clearedAt),
	],
);

export type SourceRow = typeof sources.$inferSelect;
export type SignalRow = typeof signals.$inferSelect;

/** A workspace admin's approval for one assignment of an issue to a runner. */
export const workRunRequests = sqliteTable(
	"work_run_requests",
	{
		id: text("id").primaryKey(),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id),
		assignmentVersion: integer("assignment_version").notNull(),
		runnerId: text("runner_id").notNull(),
		repository: text("repository").notNull(),
		// Keep the claim even if the destination is removed and the signal goes with it.
		sourceId: text("source_id").notNull(),
		// The only executor whose claim the request accepts.
		executor: text("executor", { enum: WORK_RUN_EXECUTORS }).notNull().default("local-runner"),
		activeAttemptId: text("active_attempt_id"),
		lastAttemptId: text("last_attempt_id"),
		attempts: integer("attempts").notNull().default(0),
	},
	(table) => [
		uniqueIndex("work_run_requests_assignment_idx").on(table.issueId, table.assignmentVersion),
		uniqueIndex("work_run_requests_active_idx")
			.on(table.issueId)
			.where(sql`${table.activeAttemptId} IS NOT NULL`),
	],
);

/** Private authority and replay cursor for a run in the existing signals table. */
export const workRunAttempts = sqliteTable(
	"work_run_attempts",
	{
		id: text("id")
			.primaryKey()
			.references(() => signals.id, { onDelete: "cascade" }),
		requestId: text("request_id")
			.notNull()
			.references(() => workRunRequests.id),
		claimId: text("claim_id").notNull(),
		tokenHash: text("token_hash").notNull(),
		attemptNo: integer("attempt_no").notNull(),
		sequence: integer("sequence").notNull().default(0),
	},
	(table) => [uniqueIndex("work_run_attempts_claim_idx").on(table.requestId, table.claimId)],
);

/**
 * The workspace's rules. `fireTimes` is the server-only record the brake counts: when the rule
 * fired lately, pruned to the last hour. It never leaves the server.
 */
export const rules = sqliteTable("rules", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	enabled: integer("enabled", { mode: "boolean" }).notNull(),
	trigger: text("trigger", { mode: "json" }).$type<RuleTrigger>().notNull(),
	conditions: text("conditions", { mode: "json" }).$type<RuleCondition[]>().notNull(),
	actions: text("actions", { mode: "json" }).$type<RuleAction[]>().notNull(),
	creatorId: text("creator_id").notNull(),
	fireTimes: text("fire_times", { mode: "json" }).$type<number[]>().notNull().default(sql`'[]'`),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

/** A rule's log, capped at the newest entries per rule. Deleting a rule deletes them. */
export const ruleLogs = sqliteTable(
	"rule_logs",
	{
		id: text("id").primaryKey(),
		ruleId: text("rule_id")
			.notNull()
			.references(() => rules.id),
		kind: text("kind", { enum: RULE_LOG_KINDS }).notNull(),
		detail: text("detail"),
		issueId: text("issue_id"),
		at: integer("at").notNull(),
	},
	(table) => [index("rule_logs_rule_idx").on(table.ruleId, table.at)],
);

export type RuleRow = typeof rules.$inferSelect;
export type RuleLogRow = typeof ruleLogs.$inferSelect;

export const panels = sqliteTable(
	"panels",
	{
		id: text("id").primaryKey(),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id),
		openedBy: text("opened_by").notNull(),
		deadlineAt: integer("deadline_at").notNull(),
		openedAt: integer("opened_at").notNull(),
		round: integer("round").notNull().default(1),
		state: text("state", { enum: ["open", "revealed"] })
			.notNull()
			.default("open"),
		revealedAt: integer("revealed_at"),
		revealReason: text("reveal_reason", { enum: ["complete", "deadline"] }),
	},
	(table) => [index("panels_state").on(table.state)],
);

export const panelSeats = sqliteTable(
	"panel_seats",
	{
		panelId: text("panel_id")
			.notNull()
			.references(() => panels.id),
		memberId: text("member_id").notNull(),
		body: text("body"),
		submittedAt: integer("submitted_at"),
		alias: text("alias"),
	},
	(table) => [uniqueIndex("panel_seats_member").on(table.panelId, table.memberId)],
);

export const flowsReleaseLinks = sqliteTable("flows_release_links", {
	issueId: text("issue_id").primaryKey(),
	releaseKey: text("release_key").notNull().unique(),
	agentsSourceId: text("agents_source_id").notNull(),
	growthSourceId: text("growth_source_id").notNull(),
	agentsWorkspaceId: text("agents_workspace_id").notNull(),
	agentsRunId: text("agents_run_id").notNull(),
	flowRevision: text("flow_revision").notNull(),
	signedSourceDigest: text("signed_source_digest").notNull(),
});

export const flowsTransitions = sqliteTable(
	"flows_transitions",
	{
		releaseKey: text("release_key")
			.notNull()
			.references(() => flowsReleaseLinks.releaseKey),
		transitionId: text("transition_id").notNull(),
		sequence: integer("sequence").notNull(),
		state: text("state", { enum: ["waiting", "unknown", "sent", "rejected", "failed"] }).notNull(),
		providerRef: text("provider_ref"),
	},
	(t) => [
		primaryKey({ columns: [t.releaseKey, t.transitionId] }),
		uniqueIndex("flows_transition_sequence_idx").on(t.releaseKey, t.sequence),
	],
);

/**
 * One outside program's board of what it is doing (AGT-363), posted whole and replaced whole.
 * The key is the program's own name for the board, so a post never names another program's board.
 * Sections and their rows travel as one JSON document: a board is written and read whole, never
 * a row at a time.
 */
export const statusBoards = sqliteTable("status_boards", {
	key: text("key").primaryKey(),
	title: text("title").notNull(),
	asOf: integer("as_of").notNull(),
	sections: text("sections", { mode: "json" }).notNull(),
	updatedAt: integer("updated_at").notNull(),
});
