import type {
	Activity,
	ActivityChange,
	ActivitySource,
	Comment,
	Issue,
	Label,
	RelationKind,
	WorkflowStatus,
} from "@gateweave/track-protocol";
import {
	inAgentLog,
	isIssueUndoChange,
	MAX_BATCH_UNDO_ACTIVITIES,
	personIds,
	personNames,
} from "@gateweave/track-protocol";
import { uuidv7 } from "@gateweave/track-sync-client";
import { useSyncClient, useSyncStatus } from "@gateweave/track-sync-client/react";
import {
	Archive,
	ArchiveRestore,
	Ban,
	Bot,
	CalendarClock,
	CalendarDays,
	CircleUserRound,
	Ellipsis,
	FileText,
	Gauge,
	Inbox,
	IterationCcw,
	Layers,
	ListTree,
	type LucideIcon,
	Pencil,
	Plus,
	Tag,
	UserRound,
} from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Markdown } from "#/components/markdown";
import { MemberAvatar } from "#/components/members/member-avatar";
import { useMentions } from "#/components/mention-menu";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Kbd } from "#/components/ui/kbd";
import { Textarea } from "#/components/ui/textarea";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";
import { actorName } from "#/lib/actors";
import { cycleName } from "#/lib/cycles";
import { formatDateTime, formatDay, formatRelative } from "#/lib/dates";
import { draftNames, readDraft, restoredDrafts, writeDraft } from "#/lib/drafts";
import { MOD_LABEL } from "#/lib/hotkeys";
import { estimateLabel, issueKey } from "#/lib/issues";
import { send } from "#/lib/mutations";
import {
	useCyclesById,
	useIssueActivity,
	useIssueComments,
	useIssuesById,
	useLabelsById,
	useMembersById,
	useProjectsById,
	useRulesById,
	useStatuses,
	useTeamsById,
} from "#/lib/queries";
import { RELATION_META } from "#/lib/relations";
import { statusOf } from "#/lib/statuses";
import { AttachButton, useAttachFiles } from "./attach-files";
import { LabelChip } from "./labels";
import { PRIORITY_META, PriorityIcon, StatusIcon } from "./meta";

type Entry =
	| { kind: "created"; key: string; at: number; actorId: string }
	| { kind: "activity"; key: string; at: number; activity: Activity }
	| { kind: "comment"; key: string; at: number; comment: Comment };

/** History and comments in one timeline, oldest first, starting with the issue's creation. */
function timeline(issue: Issue, activity: Activity[], comments: Comment[]): Entry[] {
	const entries: Entry[] = [
		...activity.map((a) => ({
			kind: "activity" as const,
			key: a.id,
			at: a.createdAt,
			activity: a,
		})),
		...comments.map((c) => ({ kind: "comment" as const, key: c.id, at: c.createdAt, comment: c })),
	];
	entries.sort((a, b) => a.at - b.at);
	return [
		{ kind: "created", key: "created", at: issue.createdAt, actorId: issue.creatorId },
		...entries,
	];
}

export function IssueActivity({ issue }: { issue: Issue }) {
	const activity = useIssueActivity(issue.id);
	const comments = useIssueComments(issue.id);
	return <ActivitySection key={issue.id} issue={issue} activity={activity} comments={comments} />;
}

/**
 * An archived issue's history and comments, as the server sent them: the replica does not hold
 * them. Read-only, without a box for a new comment; restoring the issue brings those back.
 */
export function ArchivedActivity({
	issue,
	activity,
	comments,
}: {
	issue: Issue;
	activity: Activity[];
	comments: Comment[];
}) {
	return <ActivitySection issue={issue} activity={activity} comments={comments} readOnly />;
}

function ActivitySection({
	issue,
	activity,
	comments,
	readOnly = false,
}: {
	issue: Issue;
	activity: Activity[];
	comments: Comment[];
	readOnly?: boolean;
}) {
	const members = useMembersById();
	// The agents' talk goes into a closed log, so a card opens with the work and what waits for
	// people. Nothing is hidden for good: the log opens with a click, or by itself for a link.
	const logged = useMemo(() => {
		// Nobody waits for a member who left; the server counts them the same way.
		const present = [...members.values()].filter((member) => member.removedAt === null);
		const people = personNames(present);
		const ids = personIds(present);
		return comments.filter((comment) =>
			inAgentLog(comment, members.get(comment.authorId), people, ids),
		);
	}, [comments, members]);
	const entries = useMemo(() => {
		const inLog = new Set(logged.map((comment) => comment.id));
		return timeline(
			issue,
			activity,
			comments.filter((comment) => !inLog.has(comment.id)),
		);
	}, [issue, activity, comments, logged]);
	const edits = useCommentEdits(issue.id);
	const role = useMyRole();
	const canUndo = !readOnly && issue.archivedAt === null && role !== "agent";
	const reverted = useMemo(
		() =>
			new Set(
				activity.flatMap((entry) =>
					entry.change.type === "undoBatch"
						? entry.change.activityIds
						: entry.undoOfActivityId
							? [entry.undoOfActivityId]
							: [],
				),
			),
		[activity],
	);
	const client = useSyncClient();
	useSyncStatus();
	const [selected, setSelection] = useState<{
		actorId: string;
		ids: string[];
		group?: string;
	} | null>(null);
	const [confirmedIds, setConfirmedIds] = useState<string[] | null>(null);
	const [observedTime, setObservedTime] = useState(0);
	const queuedIds = new Set<string>();
	let batchPending = false;
	for (const { mutation } of client.getPending()) {
		if (mutation.name === "activity.undo" && mutation.args.issueId === issue.id) {
			queuedIds.add(mutation.args.activityId);
		}
		if (mutation.name === "activity.undoBatch" && mutation.args.issueId === issue.id) {
			batchPending = true;
			for (const id of mutation.args.activityIds) queuedIds.add(id);
		}
	}
	const now = Math.max(observedTime, Date.now());
	const candidates = activity.filter(
		(row) =>
			canUndo &&
			row.undoUntil !== undefined &&
			row.undoUntil > now &&
			isIssueUndoChange(row.change) &&
			!reverted.has(row.id) &&
			!queuedIds.has(row.id),
	);
	const nextDeadline = candidates.reduce(
		(deadline, row) => Math.min(deadline, row.undoUntil ?? Infinity),
		Infinity,
	);
	useEffect(() => {
		if (!Number.isFinite(nextDeadline)) return;
		const delay = () => Math.max(0, Math.min(nextDeadline - Date.now(), 2_147_483_647));
		function checkDeadline() {
			const time = Date.now();
			if (time >= nextDeadline) setObservedTime(time);
			else timer = setTimeout(checkDeadline, delay());
		}
		let timer = setTimeout(checkDeadline, delay());
		return () => clearTimeout(timer);
	}, [nextDeadline]);
	const candidateCounts = new Map<string, number>();
	const groups = new Map<string, string[]>();
	for (const { actorId, id, undoGroup } of candidates) {
		candidateCounts.set(actorId, (candidateCounts.get(actorId) ?? 0) + 1);
		if (!undoGroup) continue;
		const ids = groups.get(undoGroup);
		if (ids) ids.push(id);
		else groups.set(undoGroup, [id]);
	}
	const candidateIds = new Set(
		candidates.filter((row) => (candidateCounts.get(row.actorId) ?? 0) >= 2).map((row) => row.id),
	);
	const groupStarts = new Set(
		[...groups.values()]
			.filter((ids) => ids.length >= 2 && ids.length <= MAX_BATCH_UNDO_ACTIVITIES)
			.map(([first]) => first),
	);
	const idsOf = (selection: typeof selected) =>
		selection?.group
			? (groups.get(selection.group) ?? [])
			: (selection?.ids.filter((id) => candidateIds.has(id)) ?? []);
	const selectedIds = idsOf(selected);
	const canConfirm = selectedIds.length >= 2 && selectedIds.length <= MAX_BATCH_UNDO_ACTIVITIES;
	const confirmationMatches =
		confirmedIds?.length === selectedIds.length &&
		confirmedIds.every((id, index) => id === selectedIds[index]);
	useEffect(() => {
		if (!confirmationMatches) setConfirmedIds(null);
	}, [confirmationMatches]);
	const toggle = (entry: Activity) => {
		setConfirmedIds(null);
		setSelection((current) => {
			const ids = current?.actorId === entry.actorId ? idsOf(current) : [];
			return {
				actorId: entry.actorId,
				ids: ids.includes(entry.id) ? ids.filter((id) => id !== entry.id) : [...ids, entry.id],
			};
		});
	};

	return (
		<section aria-labelledby="activity-heading" className="space-y-4 border-t pt-6">
			<h2 id="activity-heading" className="text-sm font-medium">
				Activity
			</h2>
			{canUndo && (candidateIds.size >= 2 || selected) && (
				<div className="flex items-center gap-2 text-xs">
					<Button
						size="sm"
						variant="outline"
						onClick={() => {
							setSelection(selected ? null : { actorId: "", ids: [] });
							setConfirmedIds(null);
						}}
					>
						{selected ? "Cancel selection" : "Select agent edits"}
					</Button>
					{selected && (
						<>
							<span>
								{selectedIds.length} selected (2–{MAX_BATCH_UNDO_ACTIVITIES})
							</span>
							<Button
								size="sm"
								disabled={!canConfirm || batchPending}
								onClick={() => setConfirmedIds(selectedIds)}
							>
								Undo selected
							</Button>
						</>
					)}
				</div>
			)}
			{batchPending && (
				<p role="status" className="text-muted-foreground text-xs">
					Batch undo queued
				</p>
			)}
			{canUndo && canConfirm && confirmedIds && confirmationMatches && (
				<ConfirmDialog
					title={`Undo ${confirmedIds.length} agent edits?`}
					confirmLabel="Undo selected"
					onClose={() => setConfirmedIds(null)}
					onConfirm={() => {
						send(client, {
							name: "activity.undoBatch",
							args: { issueId: issue.id, activityIds: confirmedIds },
						});
						setConfirmedIds(null);
						setSelection(null);
					}}
				>
					Track will check the original edits and restore any safe field. A field with an incomplete
					or stale chain may be skipped.
				</ConfirmDialog>
			)}
			<ol className="space-y-3">
				{entries.map((entry) => (
					<li
						key={entry.key}
						id={
							entry.kind === "activity"
								? `activity-${entry.key}`
								: entry.kind === "comment"
									? `comment-${entry.key}`
									: undefined
						}
					>
						{entry.kind === "comment" ? (
							<CommentItem comment={entry.comment} readOnly={readOnly} edits={edits} />
						) : (
							<HistoryItem
								teamId={issue.teamId}
								actorId={entry.kind === "created" ? entry.actorId : entry.activity.actorId}
								change={entry.kind === "created" ? null : entry.activity.change}
								proposedBy={entry.kind === "created" ? null : entry.activity.proposedBy}
								source={entry.kind === "created" ? null : entry.activity.source}
								reversal={entry.kind === "activity" && !!entry.activity.undoOfActivityId}
								at={entry.at}
							>
								{entry.kind === "activity" && entry.activity.change.type === "undoBatch" && (
									<div className="flex flex-wrap gap-2 text-xs">
										{entry.activity.change.activityIds.map((id, index) => (
											<a key={id} href={`#activity-${id}`} className="underline underline-offset-2">
												Original edit {index + 1}
											</a>
										))}
									</div>
								)}
								{canUndo && entry.kind === "activity" && entry.activity.undoUntil !== undefined && (
									<>
										{!selected && groupStarts.has(entry.activity.id) && (
											<Button
												size="sm"
												variant="ghost"
												onClick={() =>
													setSelection({
														actorId: entry.activity.actorId,
														ids: [],
														group: entry.activity.undoGroup,
													})
												}
											>
												Select edits from this run
											</Button>
										)}
										{selected && candidateIds.has(entry.activity.id) && (
											<span className="flex items-center gap-1 text-xs">
												<Checkbox
													aria-label={`Select ${entry.activity.change.type} edit`}
													checked={selectedIds.includes(entry.activity.id)}
													disabled={
														(selectedIds.length >= MAX_BATCH_UNDO_ACTIVITIES &&
															!selectedIds.includes(entry.activity.id)) ||
														(selectedIds.length > 0 && selected.actorId !== entry.activity.actorId)
													}
													onCheckedChange={() => toggle(entry.activity)}
												/>
												Select
											</span>
										)}
										<UndoActivityAction
											activity={entry.activity}
											fieldVersions={issue.undoFieldVersions}
											reverted={reverted.has(entry.key)}
											pending={queuedIds.has(entry.key)}
											expired={now >= entry.activity.undoUntil}
											allowUndo={!selected}
										/>
									</>
								)}
							</HistoryItem>
						)}
					</li>
				))}
			</ol>
			{!readOnly && <CommentComposer issueId={issue.id} />}
			{logged.length > 0 && <AgentLog comments={logged} readOnly={readOnly} edits={edits} />}
		</section>
	);
}

/**
 * Which comments are being edited, and the text typed so far, kept by the card rather than by each
 * comment. A comment leaves the page while the agent log is closed, and moves between the log and
 * the comments when the members it names change; an edit and its unsaved text survive both.
 */
interface CommentEdits {
	editing: ReadonlySet<string>;
	drafts: Map<string, string>;
	/** Holds the text of an edit, also past a reload; `saved` is what the comment says now. */
	keep(id: string, body: string, saved: string): void;
	start(id: string): void;
	stop(id: string): void;
}

function useCommentEdits(issueId: string): CommentEdits {
	const { userId } = useWorkspace();
	const prefix = `edit:${issueId}:`;
	// An edit that was open when the page was loaded again is open again, with its text.
	const [stored] = useState(
		() =>
			new Map(
				draftNames(userId, prefix).map((name) => [
					name.slice(prefix.length),
					readDraft(userId, name) ?? "",
				]),
			),
	);
	const [editing, setEditing] = useState<ReadonlySet<string>>(() => new Set(stored.keys()));
	const drafts = useRef(stored);
	return useMemo(
		() => ({
			editing,
			drafts: drafts.current,
			keep: (id, body, saved) => {
				drafts.current.set(id, body);
				writeDraft(userId, prefix + id, body === saved ? "" : body);
			},
			start: (id) => setEditing((ids) => new Set(ids).add(id)),
			stop: (id) => {
				drafts.current.delete(id);
				writeDraft(userId, prefix + id, "");
				setEditing((ids) => new Set([...ids].filter((other) => other !== id)));
			},
		}),
		[editing, userId, prefix],
	);
}

/** The comment id in an address such as `#comment-<id>`; null for any other or a malformed one. */
function commentInHash(hash: string): string | null {
	const raw = hash.match(/^#comment-(.+)$/)?.[1];
	if (!raw) return null;
	try {
		return decodeURIComponent(raw);
	} catch {
		return null;
	}
}

/**
 * The comments agents wrote to each other, closed until someone opens it. A link to a comment in
 * it (`#comment-<id>`) opens it and scrolls there, so nothing an agent wrote is out of reach.
 */
function AgentLog({
	comments,
	readOnly,
	edits,
}: {
	comments: Comment[];
	readOnly: boolean;
	edits: CommentEdits;
}) {
	const [open, setOpen] = useState(false);
	const listId = useId();
	const ids = useMemo(() => new Set(comments.map((comment) => comment.id)), [comments]);
	// The address a link brought is followed once: when it is new, or when its comment arrives
	// with a later sync. After that, closing the log or scrolling away holds while comments sync.
	// Going to any other address forgets it, so coming back to the same link follows it again.
	const followed = useRef<string | null>(null);
	const seen = useRef<string | null>(null);
	// The comment a followed link should bring into view, scrolled to once its row is on the page.
	// Going to another address drops it, so an older link never scrolls over a newer one.
	const [target, setTarget] = useState<string | null>(null);
	useEffect(() => {
		function follow() {
			const hash = window.location.hash;
			if (hash !== seen.current) {
				seen.current = hash;
				followed.current = null;
				setTarget(null);
			}
			if (hash === followed.current) return;
			const id = commentInHash(hash);
			if (!id || !ids.has(id)) return;
			followed.current = hash;
			setOpen(true);
			setTarget(id);
		}
		follow();
		window.addEventListener("hashchange", follow);
		window.addEventListener("popstate", follow);
		return () => {
			window.removeEventListener("hashchange", follow);
			window.removeEventListener("popstate", follow);
		};
	}, [ids]);
	// After the render that put the row on the page, whether the log was closed or already open.
	useEffect(() => {
		if (!target || !open) return;
		const row = document.getElementById(`comment-${target}`);
		if (!row) return;
		row.scrollIntoView();
		setTarget(null);
	}, [target, open, comments]);
	return (
		<div className="border-t pt-4">
			<Button
				variant="ghost"
				size="sm"
				aria-expanded={open}
				aria-controls={listId}
				onClick={() => setOpen((value) => !value)}
				className="-ml-2 text-muted-foreground"
			>
				<Bot aria-hidden />
				Agent log ({comments.length})
			</Button>
			<ol id={listId} hidden={!open} className="mt-3 space-y-3">
				{open &&
					comments.map((comment) => (
						<li key={comment.id} id={`comment-${comment.id}`}>
							<CommentItem comment={comment} readOnly={readOnly} edits={edits} />
						</li>
					))}
			</ol>
		</div>
	);
}

/** One line of history. A null change is the issue's creation. */
function HistoryItem({
	teamId,
	actorId,
	change,
	proposedBy,
	source,
	reversal,
	at,
	children,
}: {
	/** The issue's team, whose statuses the entry names. */
	teamId: string;
	actorId: string;
	change: ActivityChange | null;
	/** The agent whose proposal the actor accepted. */
	proposedBy: string | null;
	/** The pull request or commit on GitHub that made the change. */
	source: ActivitySource | null;
	reversal: boolean;
	at: number;
	children?: ReactNode;
}) {
	const members = useMembersById();
	const rules = useRulesById();
	const labels = useLabelsById();
	const projects = useProjectsById();
	const issues = useIssuesById();
	const teams = useTeamsById();
	const cycles = useCyclesById();
	const statuses = useStatuses();
	const name = (id: string | null) => (id ? actorName(id, members, rules) : "nobody");
	// A removed status keeps its row, so history still names it.
	const status = (key: string) => statusOf(statuses, { teamId, status: key });
	const projectName = (id: string | null) =>
		id ? (projects.get(id)?.name ?? "a deleted project") : "no project";
	const cycleTitle = (id: string | null) => {
		const cycle = id ? cycles.get(id) : undefined;
		return cycle ? cycleName(cycle) : "a removed cycle";
	};
	const issueName = (id: string | null) => {
		const issue = id ? issues.get(id) : undefined;
		return issue ? `${issueKey(teams.get(issue.teamId), issue)} ${issue.title}` : "a deleted issue";
	};
	const { icon, text } = describe(change, actorId, reversal, {
		name,
		status,
		labels,
		projectName,
		cycleTitle,
		issueName,
	});

	return (
		<div className="flex items-start gap-2 px-1 text-xs text-muted-foreground">
			<span className="flex size-5 shrink-0 items-center justify-center">{icon}</span>
			<p className="min-w-0 flex-1 leading-5">
				<span className="font-medium text-foreground">{name(actorId)}</span>{" "}
				{reversal && change?.type === "priority"
					? `reverted the priority to ${PRIORITY_META[change.to].label}`
					: reversal && change?.type === "estimate"
						? `reverted the estimate to ${estimateValue(change.to)}`
						: text}
				{proposedBy && <>, as {name(proposedBy)} proposed</>}
				{source && (
					<>
						{" "}
						via{" "}
						<a
							href={source.url}
							target="_blank"
							rel="noreferrer"
							className="font-mono text-foreground hover:underline"
						>
							{source.label}
						</a>
					</>
				)}
				<span aria-hidden> · </span>
				<time dateTime={new Date(at).toISOString()} title={formatDateTime(at)}>
					{formatRelative(at)}
				</time>
			</p>
			{children}
		</div>
	);
}

function estimateValue(value: number | null): string {
	return value === null ? "No estimate" : estimateLabel(value);
}

function UndoActivityAction({
	activity,
	fieldVersions,
	reverted,
	pending,
	expired,
	allowUndo,
}: {
	activity: Activity;
	fieldVersions: Issue["undoFieldVersions"];
	reverted: boolean;
	pending: boolean;
	expired: boolean;
	allowUndo: boolean;
}) {
	const { id, issueId, change } = activity;
	const client = useSyncClient();
	const [confirming, setConfirming] = useState(false);

	if (!isIssueUndoChange(change)) return null;
	const field = change.type;
	if (reverted) return <span className="leading-5">Reverted</span>;
	if (pending) return <span className="leading-5">Revert queued</span>;
	if (expired) return <span className="leading-5">Undo expired</span>;

	if (activity.undoVersion === undefined || fieldVersions?.[field] === undefined) {
		return <span className="leading-5">Undo unavailable</span>;
	}
	if (fieldVersions[field] !== activity.undoVersion) {
		return <span className="leading-5">Undo unavailable. The {field} changed.</span>;
	}
	if (!allowUndo) return null;
	const value =
		field === "priority"
			? PRIORITY_META[change.from].label
			: field === "estimate"
				? estimateValue(change.from)
				: `“${change.from}”`;
	return (
		<>
			<Button
				size="sm"
				variant="ghost"
				className="h-5 px-2 text-xs"
				aria-label={`Undo ${field} change`}
				onClick={() => setConfirming(true)}
			>
				Undo
			</Button>
			{confirming && (
				<ConfirmDialog
					title={`Revert ${field}?`}
					confirmLabel="Revert"
					onClose={() => setConfirming(false)}
					onConfirm={() => {
						send(client, { name: "activity.undo", args: { activityId: id, issueId } });
						setConfirming(false);
					}}
				>
					<span className="wrap-anywhere">{`Restore the ${field} to ${value}.`}</span>
				</ConfirmDialog>
			)}
		</>
	);
}

/** How history names what entries refer to by id. */
interface Names {
	name: (id: string | null) => string;
	status: (key: string) => WorkflowStatus;
	labels: ReadonlyMap<string, Label>;
	projectName: (id: string | null) => string;
	cycleTitle: (id: string | null) => string;
	issueName: (id: string | null) => string;
}

function describe(
	change: ActivityChange | null,
	actorId: string,
	reversal: boolean,
	{ name, status, labels, projectName, cycleTitle, issueName }: Names,
): { icon: ReactNode; text: ReactNode } {
	const plain = (Icon: LucideIcon, text: ReactNode) => ({
		icon: <Icon className="size-3.5" />,
		text,
	});
	if (!change) return plain(Plus, "created the issue");

	switch (change.type) {
		case "undoBatch": {
			const outcomes = {
				restored: "restored",
				unchanged: "already at the restored value",
				expired: "undo expired",
				stale: "changed or has a gap",
			} as const;
			const summary = Object.entries(change.fields)
				.map(([field, result]) => `${field} ${outcomes[result as keyof typeof outcomes]}`)
				.join(", ");
			return plain(IterationCcw, `undid selected agent edits (${summary})`);
		}
		case "signal":
			return plain(Pencil, `marked the signal ${change.to}`);
		case "status":
			return {
				icon: <StatusIcon status={status(change.to)} className="size-3.5" />,
				text: (
					<>
						changed the status from {status(change.from).name} to{" "}
						<Strong>{status(change.to).name}</Strong>
					</>
				),
			};
		case "priority": {
			const icon = <PriorityIcon priority={change.to} className="size-3.5" />;
			if (change.to === 0) return { icon, text: "removed the priority" };
			const to = <Strong>{PRIORITY_META[change.to].label}</Strong>;
			if (change.from === 0) return { icon, text: <>set the priority to {to}</> };
			return {
				icon,
				text: (
					<>
						changed the priority from {PRIORITY_META[change.from].label} to {to}
					</>
				),
			};
		}
		case "assignee":
			if (change.to === null) {
				return plain(UserRound, <>unassigned {name(change.from)}</>);
			}
			if (change.to === actorId && change.from === null) {
				return plain(UserRound, "assigned the issue to themselves");
			}
			return plain(
				UserRound,
				change.from === null ? (
					<>
						assigned <Strong>{name(change.to)}</Strong>
					</>
				) : (
					<>
						reassigned the issue from {name(change.from)} to <Strong>{name(change.to)}</Strong>
					</>
				),
			);
		case "project":
			if (change.to === null) {
				return plain(Layers, <>removed the issue from {projectName(change.from)}</>);
			}
			return plain(
				Layers,
				change.from === null ? (
					<>
						added the issue to <Strong>{projectName(change.to)}</Strong>
					</>
				) : (
					<>
						moved the issue from {projectName(change.from)} to{" "}
						<Strong>{projectName(change.to)}</Strong>
					</>
				),
			);
		case "cycle":
			if (change.to === null) {
				return plain(IterationCcw, <>removed the issue from {cycleTitle(change.from)}</>);
			}
			return plain(
				IterationCcw,
				change.from === null ? (
					<>
						added the issue to <Strong>{cycleTitle(change.to)}</Strong>
					</>
				) : (
					<>
						moved the issue from {cycleTitle(change.from)} to{" "}
						<Strong>{cycleTitle(change.to)}</Strong>
					</>
				),
			);
		case "title":
			return plain(
				Pencil,
				<>
					{reversal ? "reverted the title to" : "renamed the issue to"}{" "}
					<Strong title={`Was “${change.from}”`}>“{change.to}”</Strong>
				</>,
			);
		case "description":
			return plain(FileText, "updated the description");
		case "comment":
			return plain(Pencil, <CommentEditDescription from={change.from} />);
		case "intake":
			return change.accepted
				? plain(Inbox, "accepted the request")
				: plain(Ban, "declined the request");
		case "archived":
			return change.archived
				? plain(Archive, "archived the issue")
				: plain(ArchiveRestore, "restored the issue");
		case "label": {
			const found = labels.get(change.labelId);
			const chip = found ? <LabelChip label={found} /> : "a deleted label";
			return plain(
				Tag,
				<span className="inline-flex flex-wrap items-center gap-1 align-middle">
					{change.added ? "added" : "removed"} {chip}
				</span>,
			);
		}
		case "parent":
			if (change.to === null) {
				return plain(ListTree, <>removed the issue from {issueName(change.from)}</>);
			}
			return plain(
				ListTree,
				change.from === null ? (
					<>
						made the issue a sub-issue of <Strong>{issueName(change.to)}</Strong>
					</>
				) : (
					<>
						moved the issue from {issueName(change.from)} to <Strong>{issueName(change.to)}</Strong>
					</>
				),
			);
		case "relation":
			return plain(
				RELATION_META[change.kind].icon,
				relationText(change.kind, change.added, <Strong>{issueName(change.issueId)}</Strong>),
			);
		case "startDate":
			return plain(CalendarDays, dateText("start date", change.from, change.to));
		case "dueDate":
			return plain(CalendarClock, dateText("due date", change.from, change.to));
		case "estimate":
			if (change.to === null) return plain(Gauge, "removed the estimate");
			return plain(
				Gauge,
				change.from === null ? (
					<>
						estimated the issue at <Strong>{estimateLabel(change.to)}</Strong>
					</>
				) : (
					<>
						changed the estimate from {estimateLabel(change.from)} to{" "}
						<Strong>{estimateLabel(change.to)}</Strong>
					</>
				),
			);
	}
}

/** A comment edit in history, with its previous text behind a button that works by keyboard and touch. */
export function CommentEditDescription({ from }: { from: string }) {
	const [open, setOpen] = useState(false);
	const id = useId();
	return (
		<>
			edited a comment{" "}
			<button
				type="button"
				aria-expanded={open}
				aria-controls={id}
				onClick={() => setOpen((value) => !value)}
				className="text-foreground underline-offset-2 hover:underline"
			>
				{open ? "Hide the previous text" : "Show the previous text"}
			</button>
			<span
				id={id}
				hidden={!open}
				className="mt-1 block whitespace-pre-wrap break-words rounded-md border bg-muted/30 px-2 py-1 text-sm text-foreground"
			>
				{from}
			</span>
		</>
	);
}

function relationText(kind: RelationKind, added: boolean, other: ReactNode): ReactNode {
	switch (kind) {
		case "blocks":
			return added ? (
				<>marked the issue as blocking {other}</>
			) : (
				<>marked the issue as no longer blocking {other}</>
			);
		case "blocked_by":
			return added ? (
				<>marked the issue as blocked by {other}</>
			) : (
				<>marked the issue as no longer blocked by {other}</>
			);
		case "duplicate_of":
			return added ? (
				<>marked the issue as a duplicate of {other}</>
			) : (
				<>marked the issue as not a duplicate of {other}</>
			);
		case "duplicated_by":
			return added ? (
				<>marked {other} as a duplicate of this issue</>
			) : (
				<>marked {other} as not a duplicate of this issue</>
			);
		case "related":
			return added ? <>related the issue to {other}</> : <>removed the relation to {other}</>;
	}
}

function dateText(field: string, from: string | null, to: string | null): ReactNode {
	if (to === null) return `removed the ${field}`;
	if (from === null) {
		return (
			<>
				set the {field} to <Strong>{formatDay(to)}</Strong>
			</>
		);
	}
	return (
		<>
			changed the {field} from {formatDay(from)} to <Strong>{formatDay(to)}</Strong>
		</>
	);
}

function Strong({ children, title }: { children: ReactNode; title?: string }) {
	return (
		<span className="font-medium text-foreground" title={title}>
			{children}
		</span>
	);
}

function CommentItem({
	comment,
	readOnly,
	edits,
}: {
	comment: Comment;
	readOnly: boolean;
	edits: CommentEdits;
}) {
	const client = useSyncClient();
	const { userId } = useWorkspace();
	const role = useMyRole();
	const members = useMembersById();
	const rules = useRulesById();
	const author = members.get(comment.authorId);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const editing = edits.editing.has(comment.id);
	const setEditing = (on: boolean) => (on ? edits.start(comment.id) : edits.stop(comment.id));
	const mine = comment.authorId === userId;
	const canDelete = !readOnly && (mine || isAdmin(role));
	// A requester's reply by email is by Email, as the request is.
	const name = actorName(comment.authorId, members, rules);

	return (
		<article
			aria-label={`Comment by ${name}`}
			className="rounded-lg border bg-card px-3 py-2.5 text-card-foreground"
		>
			<header className="flex items-center gap-2 text-xs">
				{author ? (
					<MemberAvatar member={author} className="size-5" />
				) : (
					<CircleUserRound aria-hidden className="size-5 text-muted-foreground" />
				)}
				<span className="font-medium">{name}</span>
				<time
					dateTime={new Date(comment.createdAt).toISOString()}
					title={formatDateTime(comment.createdAt)}
					className="text-muted-foreground"
				>
					{formatRelative(comment.createdAt)}
				</time>
				{comment.updatedAt > comment.createdAt && (
					<span className="text-muted-foreground" title={formatDateTime(comment.updatedAt)}>
						(edited)
					</span>
				)}
				{canDelete && !editing && (
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								variant="ghost"
								size="icon"
								className="ml-auto size-6"
								aria-label={`More for the comment by ${name}`}
							>
								<Ellipsis />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							{mine && <DropdownMenuItem onSelect={() => setEditing(true)}>Edit</DropdownMenuItem>}
							{canDelete && (
								<DropdownMenuItem
									className="text-destructive focus:text-destructive"
									onSelect={() => setConfirmDelete(true)}
								>
									Delete
								</DropdownMenuItem>
							)}
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</header>
			{editing ? (
				<CommentForm
					initial={edits.drafts.get(comment.id) ?? comment.body}
					onDraft={(body) => edits.keep(comment.id, body, comment.body)}
					submitLabel="Save"
					label="Edit comment"
					autoFocus
					onCancel={() => setEditing(false)}
					onSubmit={(body) => {
						if (body !== comment.body) {
							send(client, { name: "comment.update", args: { id: comment.id, body } });
						}
						setEditing(false);
						return true;
					}}
				/>
			) : (
				<Markdown source={comment.body} className="mt-1.5" />
			)}
			{confirmDelete && (
				<ConfirmDialog
					title="Delete comment?"
					confirmLabel="Delete comment"
					onConfirm={() => {
						send(client, { name: "comment.delete", args: { id: comment.id } });
					}}
					onClose={() => setConfirmDelete(false)}
				>
					It will be deleted for everyone in the workspace. Files attached to it stay stored, and
					members of the workspace can still open their links.
				</ConfirmDialog>
			)}
		</article>
	);
}

function CommentComposer({ issueId }: { issueId: string }) {
	const client = useSyncClient();
	const { userId } = useWorkspace();
	const name = `new:${issueId}`;
	const restored = useSyncExternalStore(
		restoredDrafts.subscribe,
		restoredDrafts.count,
		restoredDrafts.count,
	);
	return (
		<CommentForm
			key={restored}
			initial={readDraft(userId, name)}
			onDraft={(body) => writeDraft(userId, name, body)}
			submitLabel="Comment"
			label="Comment"
			placeholder="Leave a comment…"
			onSubmit={(body) =>
				send(client, { name: "comment.create", args: { id: uuidv7(), issueId, body } })
			}
		/>
	);
}

/** A comment's text box. `onSubmit` gets trimmed text and returns whether to clear the box. */
function CommentForm({
	initial = "",
	submitLabel,
	label,
	placeholder,
	autoFocus,
	onSubmit,
	onCancel,
	onDraft,
}: {
	initial?: string;
	submitLabel: string;
	label: string;
	placeholder?: string;
	autoFocus?: boolean;
	onSubmit: (body: string) => boolean;
	onCancel?: () => void;
	/** Hears every change to the text, so an unsaved edit can outlive this box. */
	onDraft?: (body: string) => void;
}) {
	const [body, setBody] = useState(initial);
	useEffect(() => {
		onDraft?.(body);
	}, [body, onDraft]);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const files = useAttachFiles(textarea, setBody);
	const mentions = useMentions(textarea, setBody);
	const empty = !body.trim();

	function submit() {
		if (!empty && onSubmit(body.trim())) setBody("");
	}

	return (
		<form
			className="mt-2 space-y-2"
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
		>
			<div className="relative">
				<Textarea
					ref={textarea}
					value={body}
					onChange={(event) => {
						setBody(event.target.value);
						mentions.update(event.currentTarget);
					}}
					onSelect={(event) => mentions.update(event.currentTarget)}
					onBlur={mentions.close}
					onKeyDown={(event) => {
						if (mentions.onKeyDown(event)) return;
						if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
							event.preventDefault();
							submit();
						} else if (event.key === "Escape") {
							event.preventDefault();
							if (onCancel) onCancel();
							else event.currentTarget.blur();
						}
					}}
					{...files?.handlers}
					{...mentions.aria}
					aria-label={label}
					placeholder={placeholder}
					autoFocus={autoFocus}
					maxLength={100_000}
					className="field-sizing-content min-h-20 resize-none"
				/>
				{mentions.menu}
			</div>
			<div className="flex items-center justify-end gap-2">
				<div className="mr-auto flex items-center gap-2 text-xs text-muted-foreground">
					{files && <AttachButton label="Attach files to the comment" onFiles={files.attach} />}
					<span className="hidden items-center gap-1 sm:flex">
						<Kbd>{MOD_LABEL}</Kbd>
						<Kbd>Enter</Kbd>
					</span>
				</div>
				{onCancel && (
					<Button type="button" variant="ghost" size="sm" onClick={onCancel}>
						Cancel
					</Button>
				)}
				<Button type="submit" size="sm" disabled={empty}>
					{submitLabel}
				</Button>
			</div>
		</form>
	);
}
