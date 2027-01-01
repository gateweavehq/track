import type { Comment, Member } from "@gateweave/track-protocol";
import { uuidv7 } from "@gateweave/track-sync-client";
import { useSyncClient } from "@gateweave/track-sync-client/react";
import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Markdown } from "#/components/markdown";
import { MemberAvatar } from "#/components/members/member-avatar";
import { StatusBoardsSection, useStatusBoards } from "#/components/overview/status-boards";
import { Button } from "#/components/ui/button";
import { Textarea } from "#/components/ui/textarea";
import { isAdmin, useWorkspace } from "#/components/workspace/context";
import { actorName } from "#/lib/actors";
import { formatDateTime, formatRelative } from "#/lib/dates";
import { commentPreview } from "#/lib/inbox";
import {
	type BetweenAgents,
	type Finished,
	finished,
	type InProgress,
	inProgress,
	type NeedsYou,
	needsYou,
	type OpenPullRequest,
	type OverviewIssue,
	openPullRequests,
	waitingBetweenAgents,
} from "#/lib/overview";
import {
	useActivitiesById,
	useCommentsById,
	useIssuesById,
	useMembersById,
	useProposalCount,
	usePullRequestsById,
	useStatuses,
	useTeamsById,
} from "#/lib/queries";
import { cn } from "#/lib/utils";
import {
	type BetweenAgentsRequests,
	getWaitingBetweenAgents,
	getWaitingRequests,
	type WaitingRequest,
	type WaitingRequests,
} from "#/lib/waiting";

/** Rows a section shows before "Show all". */
const FIRST_ROWS = 8;
/** A question up to this length shows whole; a longer one starts as a preview. */
const SHOWN_WHOLE = 1_200;
/** Comments arrive in bursts: ask again once they have settled. */
const ASK_AGAIN_MS = 1_500;
/** While they keep coming, ask at least this often. */
const ASK_AT_LEAST_MS = 10_000;

export type WaitingState<Answer extends { more: boolean } = WaitingRequests> =
	| { status: "loading" }
	/** `answer`: the last good one. It is still worth answering, and may be incomplete. */
	| { status: "failed"; answer: Answer | null }
	/** `checking`: something changed since the answer, and the server has not been asked again yet. */
	| { status: "ready"; answer: Answer; checking: boolean };

/**
 * What waits for the member's answer. The server decides it, so it is asked again when comments
 * change and when the person comes back to the tab. After a failed attempt the last good answer
 * stays, so a half-written reply does too, under a warning that something may be missing.
 */
function useWaiting<Answer extends { more: boolean }>(
	workspace: string,
	comments: ReadonlyMap<string, Comment>,
	ask: (workspace: string) => Promise<Answer | null>,
) {
	const [last, setLast] = useState<{
		answer: Answer | null;
		failed: boolean;
		workspace: string;
		comments: ReadonlyMap<string, Comment>;
	}>();
	const changedAt = useRef<number>(null);
	const [tries, setTries] = useState(0);
	const askAgain = useCallback(() => setTries((n) => n + 1), []);

	useEffect(() => {
		const visible = () => {
			if (document.visibilityState === "visible") askAgain();
		};
		document.addEventListener("visibilitychange", visible);
		window.addEventListener("online", askAgain);
		return () => {
			document.removeEventListener("visibilitychange", visible);
			window.removeEventListener("online", askAgain);
		};
	}, [askAgain]);

	const asked = last?.workspace === workspace;
	// oxlint-disable react-hooks/exhaustive-deps -- asked again whenever comments change or a retry is due.
	useEffect(() => {
		let current = true;
		changedAt.current ??= Date.now();
		const left = changedAt.current + ASK_AT_LEAST_MS - Date.now();
		const timer = setTimeout(
			async () => {
				changedAt.current = null;
				const answer = await ask(workspace).catch(() => null);
				if (!current) return;
				setLast((before) => ({
					answer: answer ?? (before?.workspace === workspace ? before.answer : null),
					failed: !answer,
					workspace,
					comments,
				}));
			},
			asked ? Math.max(0, Math.min(ASK_AGAIN_MS, left)) : 0,
		);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [workspace, comments, tries, ask]);
	// oxlint-enable react-hooks/exhaustive-deps

	const state = useMemo<WaitingState<Answer>>(() => {
		if (!last || last.workspace !== workspace) return { status: "loading" };
		if (last.failed || !last.answer) return { status: "failed", answer: last.answer };
		return { status: "ready", answer: last.answer, checking: last.comments !== comments };
	}, [last, workspace, comments]);

	return { state, askAgain };
}

/** The time ages are read against; it moves on every minute while the page is open. */
function useMinuteClock(changed: unknown): number {
	const [tick, setTick] = useState(0);
	useEffect(() => {
		const timer = setInterval(() => setTick((n) => n + 1), 60_000);
		return () => clearInterval(timer);
	}, []);
	// oxlint-disable-next-line react-hooks/exhaustive-deps -- the clock is read again when the data changes or a minute has passed.
	return useMemo(() => Date.now(), [changed, tick]);
}

/**
 * The state of the workspace on one page, for a person with a minute: what needs their answer,
 * what is being worked on, what is in review and what was finished today. The only thing to do here
 * is to answer.
 */
export function OverviewPage() {
	const { slug, role } = useWorkspace();
	const boardsState = useStatusBoards(slug);
	const issues = useIssuesById();
	const teams = useTeamsById();
	const statuses = useStatuses();
	const members = useMembersById();
	const comments = useCommentsById();
	const activities = useActivitiesById();
	const pullRequests = usePullRequestsById();
	const proposals = useProposalCount();
	const now = useMinuteClock(issues);
	const askWaiting = useCallback(
		(workspace: string) => getWaitingRequests({ data: { workspace } }),
		[],
	);
	const askBetween = useCallback(
		(workspace: string) => getWaitingBetweenAgents({ data: { workspace } }),
		[],
	);
	const { state, askAgain } = useWaiting(slug, comments, askWaiting);
	const between = useWaiting(slug, comments, askBetween);
	const askAgainBoth = useCallback(() => {
		askAgain();
		between.askAgain();
		// oxlint-disable-next-line react-hooks/exhaustive-deps -- `between` is a new object each render; its askAgain is stable.
	}, [askAgain, between.askAgain]);
	const client = useSyncClient();
	// The reference to the question is what takes it off the list, here and for agents.
	const answer = useCallback(
		async (item: NeedsYou, body: string) => {
			await client.mutate({
				name: "comment.create",
				args: {
					id: uuidv7(),
					issueId: item.id,
					body,
					routing: { type: "ack", ack_of: item.commentId },
				},
			});
			askAgain();
		},
		[client, askAgain],
	);

	const requests = state.status === "loading" ? undefined : state.answer?.requests;
	const waiting = useMemo(
		() => needsYou(requests ?? [], comments, issues, teams, now),
		[requests, comments, issues, teams, now],
	);
	const betweenRows = useMemo(
		() =>
			waitingBetweenAgents(
				between.state.status === "loading" ? [] : (between.state.answer?.requests ?? []),
				now,
			),
		[between.state, now],
	);
	const working = useMemo(
		() => inProgress(issues, comments, statuses, teams, now),
		[issues, comments, statuses, teams, now],
	);
	const reviews = useMemo(
		() => openPullRequests(pullRequests.values(), issues, teams),
		[pullRequests, issues, teams],
	);
	const done = useMemo(
		() => finished(activities.values(), issues, statuses, teams, now),
		[activities, issues, statuses, teams, now],
	);

	return (
		<div className="flex h-full flex-col overflow-y-auto">
			<header className="sticky top-0 z-30 flex h-12 shrink-0 items-center border-b bg-background px-3 sm:px-4">
				<h1 className="truncate text-sm font-medium">Overview</h1>
			</header>
			<OverviewSections
				workspace={slug}
				boardsAdmin={isAdmin(role)}
				boards={boardsState.boards}
				boardsFailed={boardsState.failed}
				onBoardsChanged={boardsState.refresh}
				state={state}
				waiting={waiting}
				betweenState={between.state}
				betweenRows={betweenRows}
				proposals={proposals}
				working={working}
				reviews={reviews}
				done={done}
				members={members}
				now={now}
				onAskAgain={askAgainBoth}
				onAnswer={answer}
			/>
		</div>
	);
}

/** The page's sections. Pure apart from "Show all", so a test can render it without a replica. */
export function OverviewSections({
	workspace,
	boardsAdmin = false,
	boards = null,
	boardsFailed = false,
	onBoardsChanged = () => {},
	state,
	waiting,
	betweenState,
	betweenRows,
	proposals,
	working,
	reviews,
	done,
	members,
	now,
	onAskAgain,
	onAnswer,
}: {
	workspace: string;
	boardsAdmin?: boolean;
	boards?: import("@gateweave/track-protocol").StatusBoard[] | null;
	boardsFailed?: boolean;
	onBoardsChanged?: () => void;
	state: WaitingState;
	waiting: { items: NeedsYou[]; missing: WaitingRequest[] };
	betweenState: WaitingState<BetweenAgentsRequests>;
	betweenRows: BetweenAgents[];
	proposals: number;
	working: InProgress[];
	reviews: OpenPullRequest[];
	done: Finished[];
	members: ReadonlyMap<string, Member>;
	now: number;
	onAskAgain: () => void;
	/** Settles once the server has the answer, and rejects if it refuses it. */
	onAnswer: (item: NeedsYou, body: string) => Promise<void>;
}) {
	const more = state.status === "ready" && state.answer.more;
	const some = waiting.items.length + waiting.missing.length > 0;
	const nothing = state.status === "ready" && !some;
	return (
		<div className="mx-auto w-full max-w-4xl space-y-8 p-3 pb-10 sm:p-6">
			<section aria-label="Needs you" className="space-y-2">
				<Heading
					title="Needs you"
					count={
						state.status === "ready"
							? `${waiting.items.length + waiting.missing.length}${more ? "+" : ""}`
							: undefined
					}
				/>
				{(state.status === "loading" || (nothing && state.checking)) && (
					<Quiet>Checking what waits for you…</Quiet>
				)}
				{state.status === "failed" && (
					<div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 p-3 text-sm">
						<p className="min-w-0 flex-1">
							Could not check what waits for you, so something may be missing here.
						</p>
						<Button variant="outline" size="sm" onClick={onAskAgain}>
							Try again
						</Button>
					</div>
				)}
				{nothing && !state.checking && <Quiet>No question waits for your answer.</Quiet>}
				{some && (
					<ul className="grid gap-2">
						{waiting.items.map((item) => (
							<NeedsYouCard
								key={item.commentId}
								item={item}
								author={actorName(item.authorId, members)}
								workspace={workspace}
								now={now}
								onAnswer={onAnswer}
							/>
						))}
						{waiting.missing.map(({ commentId, key }) => (
							<li key={commentId} className="rounded-lg border p-3 text-sm text-muted-foreground">
								A question on{" "}
								<Link
									to="/$workspace/issue/$issueKey"
									params={{ workspace, issueKey: key }}
									className="rounded font-mono text-foreground underline underline-offset-4 outline-none focus-visible:ring-1 focus-visible:ring-ring"
								>
									{key}
								</Link>
								. Its text is not here: it is still loading, or the issue is archived.
							</li>
						))}
					</ul>
				)}
				{more && <Quiet>More questions wait. Answer these first to see them.</Quiet>}
				{proposals > 0 && (
					<Link
						to="/$workspace/proposals"
						params={{ workspace }}
						className="inline-block rounded px-1 text-sm underline underline-offset-4 outline-none focus-visible:ring-1 focus-visible:ring-ring"
					>
						{proposals === 1
							? "1 proposal by an agent to accept or dismiss"
							: `${proposals} proposals by agents to accept or dismiss`}
					</Link>
				)}
			</section>

			<StatusBoardsSection
				workspace={workspace}
				admin={boardsAdmin}
				boards={boards}
				failed={boardsFailed}
				now={now}
				onChanged={onBoardsChanged}
			/>

			<BetweenAgentsSection
				workspace={workspace}
				state={betweenState}
				rows={betweenRows}
				members={members}
				now={now}
				onAskAgain={onAskAgain}
			/>

			<Rows
				title="In progress"
				empty="Nothing is in progress."
				rows={working}
				render={(row) => (
					<li key={row.id} className={ROW}>
						<MemberAvatar
							member={row.assigneeId === null ? undefined : members.get(row.assigneeId)}
							className="size-5"
						/>
						<IssueLink issue={row} workspace={workspace} />
						<span className={META}>
							{row.statusName} ·{" "}
							<span className={cn(row.quiet && "text-amber-600 dark:text-amber-500")}>
								{row.quiet ? "quiet, last activity" : "active"}{" "}
								{formatRelative(row.lastActivityAt, now)}
							</span>
						</span>
					</li>
				)}
			/>

			<Rows
				title="In review"
				empty="No pull request is open for review."
				rows={reviews}
				render={({ pullRequest, issue }) => (
					<li key={pullRequest.id} className={ROW}>
						<a
							href={pullRequest.url}
							target="_blank"
							rel="noreferrer"
							className="flex min-w-0 flex-1 basis-60 items-baseline gap-1.5 outline-none hover:underline focus-visible:underline"
						>
							<span className="truncate">{pullRequest.title}</span>
							<ExternalLink aria-hidden className="size-3 shrink-0 text-muted-foreground" />
						</a>
						<span className={META}>
							<span className="font-mono">
								{pullRequest.repository.split("/").at(-1)}#{pullRequest.number}
							</span>
							{issue && (
								<>
									{" · "}
									<Link
										to="/$workspace/issue/$issueKey"
										params={{ workspace, issueKey: issue.key }}
										className="font-mono outline-none hover:underline focus-visible:underline"
									>
										{issue.key}
									</Link>
								</>
							)}{" "}
							· {formatRelative(pullRequest.updatedAt, now)}
						</span>
					</li>
				)}
			/>

			<Rows
				title="Finished in the last 24 hours"
				empty="Nothing was finished in the last 24 hours."
				rows={done}
				render={(row) => (
					<li key={row.id} className={ROW}>
						<IssueLink issue={row} workspace={workspace} />
						<span className={META}>{formatRelative(row.at, now)}</span>
					</li>
				)}
			/>
		</div>
	);
}

/** What agents wait on from each other, read-only: the answer happens on the issue, not here. */
function BetweenAgentsSection({
	workspace,
	state,
	rows,
	members,
	now,
	onAskAgain,
}: {
	workspace: string;
	state: WaitingState<BetweenAgentsRequests>;
	rows: BetweenAgents[];
	members: ReadonlyMap<string, Member>;
	now: number;
	onAskAgain: () => void;
}) {
	const [all, setAll] = useState(false);
	const shown = all ? rows : rows.slice(0, FIRST_ROWS);
	const ready = state.status === "ready";
	const more = ready && state.answer.more;
	return (
		<section aria-label="Waiting between agents" className="space-y-2">
			<Heading
				title="Waiting between agents"
				count={ready ? `${rows.length}${more ? "+" : ""}` : undefined}
			/>
			{state.status === "loading" && <Quiet>Checking what waits between agents…</Quiet>}
			{state.status === "failed" && (
				<div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 p-3 text-sm">
					<p className="min-w-0 flex-1">
						Could not check what waits between agents, so something may be missing here.
					</p>
					<Button variant="outline" size="sm" onClick={onAskAgain}>
						Try again
					</Button>
				</div>
			)}
			{ready && rows.length === 0 && <Quiet>No open request waits between other members.</Quiet>}
			{rows.length > 0 && (
				<ul className="rounded-lg border">
					{shown.map((row) => (
						<li key={row.commentId} className={ROW}>
							<IssueLink issue={row} workspace={workspace} />
							<span className={META}>
								{actorName(row.authorId, members)} asked{" "}
								{row.recipientIds.map((id) => members.get(id)?.name ?? "unknown").join(", ")} ·{" "}
								{formatRelative(row.askedAt, now)}
								{row.dueAt !== null && (
									<>
										{" · "}
										<span className={cn(row.overdue && "font-medium text-destructive")}>
											{row.overdue ? "Was due" : "Due"} {formatDateTime(row.dueAt)}
										</span>
									</>
								)}
							</span>
						</li>
					))}
				</ul>
			)}
			{rows.length > FIRST_ROWS && (
				<Button variant="ghost" size="sm" onClick={() => setAll(!all)}>
					{all ? "Show fewer" : `Show all ${rows.length}`}
				</Button>
			)}
		</section>
	);
}

const ROW =
	"flex min-h-10 flex-wrap items-center gap-x-3 gap-y-0.5 border-b px-3 py-2 text-sm last:border-b-0";
const META = "shrink-0 text-xs text-muted-foreground";

function Heading({ title, count }: { title: string; count?: string }) {
	return (
		<h2 className="flex items-baseline gap-2 text-sm font-medium">
			{title}
			{count !== undefined && (
				<span className="font-normal text-muted-foreground tabular-nums">{count}</span>
			)}
		</h2>
	);
}

function Quiet({ children }: { children: ReactNode }) {
	return <p className="text-sm text-muted-foreground">{children}</p>;
}

function IssueLink({
	issue,
	workspace,
}: {
	issue: Pick<OverviewIssue, "key" | "title">;
	workspace: string;
}) {
	return (
		<Link
			to="/$workspace/issue/$issueKey"
			params={{ workspace, issueKey: issue.key }}
			className="flex min-w-0 flex-1 basis-60 items-baseline gap-2 outline-none hover:underline focus-visible:underline"
		>
			<span className="shrink-0 font-mono text-xs text-muted-foreground">{issue.key}</span>
			<span className="truncate">{issue.title}</span>
		</Link>
	);
}

function NeedsYouCard({
	item,
	author,
	workspace,
	now,
	onAnswer,
}: {
	item: NeedsYou;
	author: string;
	workspace: string;
	now: number;
	onAnswer: (item: NeedsYou, body: string) => Promise<void>;
}) {
	const long = item.body.length > SHOWN_WHOLE;
	const [whole, setWhole] = useState(false);
	return (
		<li className="min-w-0 rounded-lg border">
			<div className="space-y-2 p-3">
				<Link
					to="/$workspace/issue/$issueKey"
					params={{ workspace, issueKey: item.key }}
					className="flex min-w-0 items-baseline gap-2 rounded text-xs text-muted-foreground outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
				>
					<span className="shrink-0 font-mono">{item.key}</span>
					<span className="truncate">{item.title}</span>
				</Link>
				{long && !whole ? (
					<p className="text-sm wrap-anywhere">{commentPreview(item.body, 400)}</p>
				) : (
					<Markdown source={item.body} className="wrap-anywhere" />
				)}
				{long && (
					<Button
						variant="link"
						size="sm"
						className="h-auto p-0"
						aria-expanded={whole}
						aria-label={`${whole ? "Show less" : "Show all"} of the question on ${item.key}`}
						onClick={() => setWhole(!whole)}
					>
						{whole ? "Show less" : "Show all"}
					</Button>
				)}
				<p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
					<span>
						{author}, {formatRelative(item.askedAt, now)}
					</span>
					{item.dueAt !== null && (
						<span className={cn(item.overdue && "font-medium text-destructive")}>
							{item.overdue ? "Was due" : "Due"} {formatDateTime(item.dueAt)}
						</span>
					)}
				</p>
			</div>
			<AnswerForm item={item} onAnswer={onAnswer} />
		</li>
	);
}

/** Answers a question where it is asked. The text stays until the server has it. */
function AnswerForm({
	item,
	onAnswer,
}: {
	item: NeedsYou;
	onAnswer: (item: NeedsYou, body: string) => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const [body, setBody] = useState("");
	const [state, setState] = useState<"writing" | "sending" | "sent" | "refused">("writing");
	const status = useId();

	async function submit() {
		const text = body.trim();
		if (!text || state === "sending") return;
		setState("sending");
		try {
			await onAnswer(item, text);
			setState("sent");
		} catch {
			setState("refused");
		}
	}

	if (state === "sent")
		return (
			<p role="status" className="px-3 pb-3 text-sm text-muted-foreground">
				Answer sent.
			</p>
		);
	if (!open)
		return (
			<div className="px-3 pb-3">
				<Button
					variant="outline"
					size="sm"
					aria-label={`Answer ${item.key}: ${item.title}`}
					onClick={() => setOpen(true)}
				>
					Answer
				</Button>
			</div>
		);
	return (
		<form
			className="space-y-2 px-3 pb-3"
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<Textarea
				autoFocus
				aria-label={`Your answer to ${item.key}`}
				aria-describedby={status}
				value={body}
				readOnly={state === "sending"}
				onChange={(event) => {
					setBody(event.target.value);
					setState("writing");
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
						event.preventDefault();
						void submit();
					}
				}}
			/>
			<div className="flex flex-wrap items-center gap-2">
				<Button type="submit" size="sm" disabled={!body.trim() || state === "sending"}>
					Send answer
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={state === "sending"}
					onClick={() => setOpen(false)}
				>
					Cancel
				</Button>
				<p id={status} role="status" className="text-xs text-muted-foreground">
					{state === "sending" && "Sending. Offline, it goes out when you are back."}
					{state === "refused" && "Not sent. Someone may have answered already: open the issue."}
				</p>
			</div>
		</form>
	);
}

/** A titled list that starts short, so the page stays readable on a phone. */
function Rows<T>({
	title,
	empty,
	rows,
	render,
}: {
	title: string;
	empty: string;
	rows: T[];
	render: (row: T) => ReactNode;
}) {
	const [all, setAll] = useState(false);
	const shown = all ? rows : rows.slice(0, FIRST_ROWS);
	return (
		<section aria-label={title} className="space-y-2">
			<Heading title={title} count={String(rows.length)} />
			{rows.length === 0 ? (
				<Quiet>{empty}</Quiet>
			) : (
				<ul className="rounded-lg border">{shown.map(render)}</ul>
			)}
			{rows.length > FIRST_ROWS && (
				<Button variant="ghost" size="sm" onClick={() => setAll(!all)}>
					{all ? "Show fewer" : `Show all ${rows.length}`}
				</Button>
			)}
		</section>
	);
}
