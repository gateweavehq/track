import {
	INTAKE_EMAIL_ACTOR_ID,
	INTAKE_FORM_ACTOR_ID,
	type Issue,
	type Team,
} from "@gateweave/track-protocol";
import { uuidv7 } from "@gateweave/track-sync-client";
import { useSyncClient } from "@gateweave/track-sync-client/react";
import type { RequesterOfRequest } from "@gateweave/track-sync-server";
import { Link } from "@tanstack/react-router";
import { Ban, Bell, BellOff, Check, Inbox, Link2, Plus } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { IntakeChannelsDialog } from "#/components/teams/intake-channels-dialog";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import {
	isAdmin,
	useMyRole,
	useWorkspace,
	useWorkspaceActions,
} from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { actorName } from "#/lib/actors";
import { formatDateTime, formatRelative } from "#/lib/dates";
import { getRequester, resendRequesterDecision } from "#/lib/intake";
import { NOBODY_FOLLOWS, nobodyFollowsIntake } from "#/lib/intake-followers";
import { issueKey } from "#/lib/issues";
import { send } from "#/lib/mutations";
import {
	useIntakeIssues,
	useMembersById,
	useRulesById,
	useStatuses,
	useTeamStatuses,
} from "#/lib/queries";
import { statusOf } from "#/lib/statuses";
import { StatusIcon } from "./meta";

/** Accepting keeps the request's status; it can be changed first, like any issue's. */
function useAccept() {
	const client = useSyncClient();
	return (issue: Issue) => send(client, { name: "issue.accept", args: { id: issue.id } });
}

/** Whether the team can decline: a request is declined into its first canceled status. */
function useCanDecline(teamId: string): boolean {
	return useTeamStatuses(teamId).some((status) => status.category === "canceled");
}

/** Asks for an optional reply, then declines the request into the team's canceled status. */
function DeclineDialog({ issue, onClose }: { issue: Issue; onClose: () => void }) {
	const client = useSyncClient();
	const [reply, setReply] = useState("");

	function onSubmit(event: FormEvent) {
		event.preventDefault();
		const body = reply.trim();
		const sent = send(client, {
			name: "issue.decline",
			args: { id: issue.id, ...(body && { reply: { id: uuidv7(), body } }) },
		});
		if (sent) onClose();
	}

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-md">
				<form onSubmit={onSubmit} className="grid gap-4">
					<DialogHeader>
						<DialogTitle>Decline request</DialogTitle>
						<DialogDescription>
							It is canceled and leaves the intake. A reply is posted as a comment, which whoever
							filed it hears of.
						</DialogDescription>
					</DialogHeader>
					<textarea
						value={reply}
						onChange={(event) => setReply(event.target.value)}
						placeholder="Reply (optional)"
						aria-label="Reply"
						rows={4}
						// oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by the user to type a reply at once
						autoFocus
						className="min-h-24 w-full resize-y rounded-md border bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
					/>
					<DialogFooter className="gap-2">
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" variant="destructive">
							Decline
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** Accept and Decline for a request, as buttons. */
function IntakeActions({ issue, label }: { issue: Issue; label?: string }) {
	const accept = useAccept();
	const canDecline = useCanDecline(issue.teamId);
	const [declining, setDeclining] = useState(false);
	return (
		<>
			<Button
				variant="outline"
				size="sm"
				aria-label={label && `Accept ${label}`}
				onClick={() => accept(issue)}
			>
				<Check />
				Accept
			</Button>
			<Button
				variant="ghost"
				size="sm"
				aria-label={label && `Decline ${label}`}
				disabled={!canDecline}
				title={canDecline ? undefined : "The team has no canceled status to decline into"}
				onClick={() => setDeclining(true)}
			>
				<Ban />
				Decline
			</Button>
			{declining && <DeclineDialog issue={issue} onClose={() => setDeclining(false)} />}
		</>
	);
}

/** Says an issue is a request in its team's intake, with a way to accept or decline it. */
export function IntakeNotice({ issue, team }: { issue: Issue; team: Team }) {
	const { slug } = useWorkspace();
	if (!issue.intake) return null;
	return (
		<div
			role="status"
			className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border bg-muted/40 px-3 py-2 text-sm"
		>
			<Inbox className="size-4 shrink-0 text-muted-foreground" />
			<p className="min-w-0 flex-1 text-muted-foreground">
				A request in{" "}
				<Link
					to="/$workspace/team/$teamKey/intake"
					params={{ workspace: slug, teamKey: team.key }}
					className="underline-offset-2 hover:underline"
				>
					{team.name}'s intake
				</Link>
				. Lists and boards leave it out until someone accepts it.
			</p>
			<div className="flex gap-2">
				<IntakeActions issue={issue} />
			</div>
		</div>
	);
}

/** When the email about a decision has gone or failed, after the decision. */
const EMAIL_SETTLED_MS = 15_000;

/**
 * Who filed a request through a form or by email, on its page: their address as a mail link, as
 * comments here never reach them, and a decision whose email did not go, which a person can send
 * once more. Nothing for a request filed any other way.
 */
export function RequesterNote({ issue }: { issue: Issue }) {
	const { slug } = useWorkspace();
	const agent = useMyRole() === "agent";
	const filed =
		issue.creatorId === INTAKE_FORM_ACTOR_ID || issue.creatorId === INTAKE_EMAIL_ACTOR_ID;
	const [requester, setRequester] = useState<RequesterOfRequest | null>(null);
	const [sending, setSending] = useState<"idle" | "sending" | "skipped" | "failed">("idle");

	useEffect(() => {
		if (!filed) return;
		let live = true;
		const read = () =>
			getRequester({ data: { workspace: slug, issueId: issue.id } }).then(
				(found) => live && setRequester(found),
				// Without an answer the page stays as it was: the note is extra.
				() => {},
			);
		void read();
		// The email goes a little after the decision, so a decided request is read once more.
		const later = issue.intake ? undefined : setTimeout(read, EMAIL_SETTLED_MS);
		return () => {
			live = false;
			clearTimeout(later);
		};
	}, [filed, slug, issue.id, issue.intake]);

	if (!filed || !requester) return null;

	async function resend() {
		setSending("sending");
		try {
			const result = await resendRequesterDecision({
				data: { workspace: slug, issueId: issue.id },
			});
			if (result === "sent") {
				setRequester((current) => current && { ...current, unsent: null });
				setSending("idle");
			} else if (result === "none") {
				// Nothing was sent for this press: it went before, or another page is sending it now.
				setRequester(await getRequester({ data: { workspace: slug, issueId: issue.id } }));
				setSending("idle");
			} else setSending(result === "skipped" ? "skipped" : "failed");
		} catch {
			setSending("failed");
		}
	}

	const unsent = requester.unsent;
	return (
		<div className="space-y-2 rounded-md border px-3 py-2 text-sm text-muted-foreground">
			<p>
				Filed by{" "}
				<a
					href={`mailto:${requester.email}`}
					className="text-foreground underline underline-offset-2"
				>
					{requester.email}
				</a>
				. Comments here do not reach them: only the decision, with a decline's reply, is emailed.
			</p>
			{unsent && (
				<div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<p className="min-w-0 flex-1 text-foreground">
						The email telling them it was {unsent.accepted ? "accepted" : "declined"} was not sent.
						{sending === "skipped" && " It still was not: this server sends no email to them now."}
						{sending === "failed" && " It still was not. Try again later."}
					</p>
					{!agent && (
						<Button size="sm" variant="outline" disabled={sending === "sending"} onClick={resend}>
							{sending === "sending" ? "Sending…" : "Send it again"}
						</Button>
					)}
				</div>
			)}
		</div>
	);
}

/**
 * Follows the team's intake, or stops. Followers hear of each new request in their inbox, and by
 * email if they leave it unread. Agents have no inbox, so they get no button.
 */
function FollowIntakeButton({ team }: { team: Team }) {
	const client = useSyncClient();
	const { userId } = useWorkspace();
	const agent = useMyRole() === "agent";
	if (agent) return null;

	const following = team.intakeFollowers.includes(userId);
	const label = following ? "Stop following" : "Follow";
	return (
		<Button
			variant="ghost"
			size="sm"
			aria-pressed={following}
			aria-label={`${label} ${team.name}'s intake`}
			title={following ? "You hear of each new request" : "Hear of each new request"}
			onClick={() =>
				send(client, {
					name: "team.followIntake",
					args: { teamId: team.id, following: !following },
				})
			}
		>
			{following ? <BellOff /> : <Bell />}
			<span className="hidden sm:inline">{label}</span>
		</Button>
	);
}

/** A team's requests, the oldest first, each with a way to accept or decline it. */
export function TeamIntake({ team }: { team: Team }) {
	const { slug } = useWorkspace();
	const issues = useIntakeIssues(team.id);
	const statuses = useStatuses();
	const members = useMembersById();
	const rules = useRulesById();
	const actions = useWorkspaceActions();
	const admin = isAdmin(useMyRole());
	const [sharing, setSharing] = useState(false);

	// The shortcut and the palette file requests here, as the button does.
	const { setPageDefaults } = actions;
	useEffect(() => {
		setPageDefaults({ teamId: team.id, intake: true });
		return () => setPageDefaults(null);
	}, [setPageDefaults, team.id]);

	const fileRequest = () => actions.createIssue({ teamId: team.id, intake: true });

	return (
		<div className="flex h-full flex-col overflow-y-auto">
			<header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-3 sm:px-4">
				<Link
					to="/$workspace/team/$teamKey"
					params={{ workspace: slug, teamKey: team.key }}
					className="truncate text-sm text-muted-foreground hover:text-foreground"
				>
					{team.name}
				</Link>
				<span className="text-sm text-muted-foreground">/</span>
				<h1 className="text-sm font-medium">Intake</h1>
				<span className="text-sm text-muted-foreground tabular-nums">{issues.length}</span>
				<div className="ml-auto" />
				<FollowIntakeButton team={team} />
				{admin && (
					<Button
						variant="ghost"
						size="sm"
						aria-label="Form and email"
						onClick={() => setSharing(true)}
					>
						<Link2 />
						<span className="hidden sm:inline">Form and email</span>
					</Button>
				)}
				<Button variant="ghost" size="sm" onClick={fileRequest}>
					<Plus />
					<span className="hidden sm:inline">New request</span>
				</Button>
			</header>
			{nobodyFollowsIntake(team) && (
				<p
					role="status"
					className="border-b px-3 py-2 text-sm text-amber-700 sm:px-4 dark:text-amber-400"
				>
					{NOBODY_FOLLOWS} Press Follow to hear of them.
				</p>
			)}
			{issues.length === 0 ? (
				<Notice
					title="No requests waiting"
					action={
						<Button variant="outline" onClick={fileRequest}>
							New request
						</Button>
					}
				>
					Requests filed here, through the team's form or email address, or by agents over MCP, wait
					for someone to accept them into the team's workflow or decline them.
				</Notice>
			) : (
				<ul aria-label={`${team.name} intake`} className="divide-y">
					{issues.map((issue) => {
						const key = issueKey(team, issue);
						const creator = actorName(issue.creatorId, members, rules);
						return (
							<li
								key={issue.id}
								className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm sm:px-4"
							>
								<StatusIcon status={statusOf(statuses, issue)} />
								<Link
									to="/$workspace/issue/$issueKey"
									params={{ workspace: slug, issueKey: key }}
									className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
								>
									<span className="shrink-0 font-mono text-xs text-muted-foreground">{key}</span>
									<span className="truncate">{issue.title}</span>
								</Link>
								<span
									className="hidden shrink-0 text-xs text-muted-foreground sm:inline"
									title={formatDateTime(issue.createdAt)}
								>
									{creator},{formatRelative(issue.createdAt)}
								</span>
								<div className="flex shrink-0 gap-1">
									<IntakeActions issue={issue} label={key} />
								</div>
							</li>
						);
					})}
				</ul>
			)}
			{sharing && <IntakeChannelsDialog team={team} onClose={() => setSharing(false)} />}
		</div>
	);
}
