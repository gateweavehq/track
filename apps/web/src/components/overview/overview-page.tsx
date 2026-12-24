import type { Comment, Member } from "@gateweave/track-protocol";
import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { MemberAvatar } from "#/components/members/member-avatar";
import { Button } from "#/components/ui/button";
import { useWorkspace } from "#/components/workspace/context";
import { actorName } from "#/lib/actors";
import { formatDateTime, formatRelative } from "#/lib/dates";
import { commentPreview } from "#/lib/inbox";
import {
	type Finished,
	finished,
	type InProgress,
	inProgress,
	type NeedsYou,
	needsYou,
	type OpenPullRequest,
	type OverviewIssue,
	openPullRequests,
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
import { getWaitingRequests, type WaitingRequests } from "#/lib/waiting";

/** Rows a section shows before "Show all". */
const FIRST_ROWS = 8;
/** Comments arrive in bursts: ask again once they have settled. */
const ASK_AGAIN_MS = 1_500;

export type WaitingState =
	| { status: "loading" }
	| { status: "failed" }
	| { status: "ready"; answer: WaitingRequests };

/**
 * What waits for the member's answer. The server decides it, so it is asked again when comments
 * change and when the person comes back to the tab. A failed attempt after a good one keeps
 * nothing: an old list could hide a new question.
 */
function useWaiting(workspace: string, comments: ReadonlyMap<string, Comment>) {
	const [state, setState] = useState<WaitingState>({ status: "loading" });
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

	// biome-ignore lint/correctness/useExhaustiveDependencies: asked again whenever comments change or a retry is due.
	useEffect(() => {
		let current = true;
		const timer = setTimeout(
			async () => {
				try {
					const answer = await getWaitingRequests({ data: { workspace } });
					if (current) setState(answer ? { status: "ready", answer } : { status: "failed" });
				} catch {
					if (current) setState({ status: "failed" });
				}
			},
			tries === 0 && state.status === "loading" ? 0 : ASK_AGAIN_MS,
		);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [workspace, comments, tries]);

	return { state, askAgain };
}

/** The time ages are read against; it moves on every minute while the page is open. */
function useMinuteClock(changed: unknown): number {
	const [tick, setTick] = useState(0);
	useEffect(() => {
		const timer = setInterval(() => setTick((n) => n + 1), 60_000);
		return () => clearInterval(timer);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the clock is read again when the data changes or a minute has passed.
	return useMemo(() => Date.now(), [changed, tick]);
}

/**
 * The state of the workspace on one page, for a person with a minute: what needs their answer,
 * what is being worked on, what is in review and what was finished today. Read-only.
 */
export function OverviewPage() {
	const { slug } = useWorkspace();
	const issues = useIssuesById();
	const teams = useTeamsById();
	const statuses = useStatuses();
	const members = useMembersById();
	const comments = useCommentsById();
	const activities = useActivitiesById();
	const pullRequests = usePullRequestsById();
	const proposals = useProposalCount();
	const now = useMinuteClock(issues);
	const { state, askAgain } = useWaiting(slug, comments);

	const waiting = useMemo(
		() =>
			state.status === "ready"
				? needsYou(state.answer.requests, comments, issues, teams, now)
				: { items: [], missing: 0 },
		[state, comments, issues, teams, now],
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
				state={state}
				waiting={waiting}
				proposals={proposals}
				working={working}
				reviews={reviews}
				done={done}
				members={members}
				now={now}
				onAskAgain={askAgain}
			/>
		</div>
	);
}

/** The page's sections. Pure apart from "Show all", so a test can render it without a replica. */
export function OverviewSections({
	workspace,
	state,
	waiting,
	proposals,
	working,
	reviews,
	done,
	members,
	now,
	onAskAgain,
}: {
	workspace: string;
	state: WaitingState;
	waiting: { items: NeedsYou[]; missing: number };
	proposals: number;
	working: InProgress[];
	reviews: OpenPullRequest[];
	done: Finished[];
	members: ReadonlyMap<string, Member>;
	now: number;
	onAskAgain: () => void;
}) {
	const more = state.status === "ready" && state.answer.more;
	return (
		<div className="mx-auto w-full max-w-4xl space-y-8 p-3 pb-10 sm:p-6">
			<section aria-label="Needs you" className="space-y-2">
				<Heading
					title="Needs you"
					count={state.status === "ready" ? `${waiting.items.length}${more ? "+" : ""}` : undefined}
				/>
				{state.status === "loading" && <Quiet>Checking what waits for you…</Quiet>}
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
				{state.status === "ready" && waiting.items.length === 0 && waiting.missing === 0 && (
					<Quiet>No question waits for your answer.</Quiet>
				)}
				{waiting.items.length > 0 && (
					<ul className="grid gap-2">
						{waiting.items.map((item) => (
							<NeedsYouCard
								key={item.commentId}
								item={item}
								author={actorName(item.authorId, members)}
								workspace={workspace}
								now={now}
							/>
						))}
					</ul>
				)}
				{waiting.missing > 0 && (
					<Quiet>
						{waiting.missing === 1 ? "1 more question is" : `${waiting.missing} more questions are`}{" "}
						still loading.
					</Quiet>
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

function IssueLink({ issue, workspace }: { issue: OverviewIssue; workspace: string }) {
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
}: {
	item: NeedsYou;
	author: string;
	workspace: string;
	now: number;
}) {
	return (
		<li>
			<Link
				to="/$workspace/issue/$issueKey"
				params={{ workspace, issueKey: item.key }}
				className="block space-y-1.5 rounded-lg border p-3 outline-none hover:bg-accent/40 focus-visible:ring-1 focus-visible:ring-ring"
			>
				<span className="block text-sm font-medium">{item.title}</span>
				<span className="line-clamp-4 block text-sm wrap-anywhere text-muted-foreground">
					{commentPreview(item.body, 400)}
				</span>
				<span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
					<span className="font-mono">{item.key}</span>
					<span>
						{author}, {formatRelative(item.askedAt, now)}
					</span>
					{item.dueAt !== null && (
						<span className={cn(item.overdue && "font-medium text-destructive")}>
							{item.overdue ? "Was due" : "Due"} {formatDateTime(item.dueAt)}
						</span>
					)}
				</span>
			</Link>
		</li>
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
