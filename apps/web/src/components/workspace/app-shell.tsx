import { useSyncClient, useSyncStatus } from "@gateweave/track-sync-client/react";
import { Link, useRouterState } from "@tanstack/react-router";
import {
	Activity,
	ArrowLeftRight,
	Bookmark,
	Bot,
	ChevronDown,
	CircleUserRound,
	FileText,
	Inbox,
	IterationCcw,
	Keyboard,
	Layers,
	LayoutDashboard,
	Lock,
	LogOut,
	Menu,
	Plus,
	Scale,
	Search,
	Settings,
	Shield,
	SquarePen,
	UserPlus,
	UserRound,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useUnreadInboxCount } from "#/components/inbox/hooks";
import { MemberAvatar } from "#/components/members/member-avatar";
import { usePendingInvitationCount } from "#/components/pending-invitations";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Kbd } from "#/components/ui/kbd";
import { authClient } from "#/lib/auth-client";
import { MOD_LABEL } from "#/lib/hotkeys";
import { legalEntries } from "#/lib/legal";
import { loadFresh } from "#/lib/load-fresh";
import { clearPendingInvitations } from "#/lib/pending-invitation";
import { keepPushOn } from "#/lib/push-device";
import {
	useMembersById,
	useOpenAssignedCount,
	useProposalCount,
	useSavedViews,
	useTeams,
} from "#/lib/queries";
import { forgetEverything } from "#/lib/replica";
import { firstCharacter } from "#/lib/slug";
import { cn } from "#/lib/utils";
import { isAdmin, useFlag, useMyRole, useWorkspace, useWorkspaceActions } from "./context";
import { DemoBar, useDemoBar } from "./demo-bar";
import { DemoWelcome } from "./demo-welcome";
import { SyncBadge } from "./sync-status";
import { UploadOutboxDrain } from "./upload-outbox";

export function AppShell({ children }: { children: ReactNode }) {
	const { name, demo, userId } = useWorkspace();
	const [menuOpen, setMenuOpen] = useState(false);
	const menuRef = useRef<HTMLElement>(null);
	const openButtonRef = useRef<HTMLButtonElement>(null);
	const demoBar = useDemoBar(demo);
	const pathname = useRouterState({ select: (state) => state.location.pathname });

	// On small screens the sidebar is an overlay; close it once the user has gone somewhere.
	// oxlint-disable-next-line react-hooks/exhaustive-deps -- runs on navigation by design.
	useEffect(() => setMenuOpen(false), [pathname]);

	// As a dialog would: the open menu takes the focus, Escape closes it, and closing gives the
	// focus back to the button, rather than leaving it on a link that is now out of sight.
	useEffect(() => {
		if (!menuOpen) return;
		const menu = menuRef.current;
		// The menu's visibility is still turning on when this runs, and a hidden element takes no
		// focus: it is tried again each frame until it lands, for about half a second at most.
		let frame = 0;
		let tries = 0;
		const focusFirst = () => {
			menu?.querySelector<HTMLElement>("a[href], button:not([disabled])")?.focus();
			if (!menu?.contains(document.activeElement) && tries++ < 30) {
				frame = requestAnimationFrame(focusFirst);
			}
		};
		frame = requestAnimationFrame(focusFirst);
		const openButton = openButtonRef.current;
		const onKeyDown = (event: KeyboardEvent) => {
			// A dialog or a menu above this one has taken the press for itself.
			if (event.key === "Escape" && !event.defaultPrevented) setMenuOpen(false);
		};
		document.addEventListener("keydown", onKeyDown);
		// Wide enough for the sidebar to stand beside the page, it is no overlay to close.
		const wide = window.matchMedia("(min-width: 48rem)");
		const onWide = (event: MediaQueryListEvent) => event.matches && setMenuOpen(false);
		wide.addEventListener("change", onWide);
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("keydown", onKeyDown);
			wide.removeEventListener("change", onWide);
			if (menu?.contains(document.activeElement) || document.activeElement === document.body) {
				openButton?.focus();
			}
		};
	}, [menuOpen]);

	// Push turned on in this browser stays tied to the current session (push-device.ts).
	useEffect(() => {
		if (!demo) keepPushOn(userId).catch(() => {});
	}, [demo, userId]);

	return (
		<div className="flex h-dvh flex-col overflow-hidden">
			{/* The demo keeps no files, so nothing ever waits to upload there. */}
			{!demo && <UploadOutboxDrain userId={userId} />}
			<div className="flex min-h-0 flex-1">
				{menuOpen && (
					<button
						type="button"
						aria-label="Close menu"
						className="fixed inset-0 z-30 bg-black/40 md:hidden"
						onClick={() => setMenuOpen(false)}
					/>
				)}
				<aside
					id="workspace-menu"
					ref={menuRef}
					onFocus={() => {
						// A menu in here that was still closing gives the focus to its button after this one has
						// closed, while that is sliding out of sight, where the focus would be lost.
						if (!menuOpen && openButtonRef.current?.offsetParent) openButtonRef.current.focus();
					}}
					className={cn(
						"fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r bg-background transition-[translate,visibility] md:static md:w-60 md:translate-x-0",
						// Out of sight it is also out of reach of the keyboard and a screen reader.
						menuOpen ? "translate-x-0" : "-translate-x-full max-md:invisible",
					)}
				>
					<Sidebar />
				</aside>
				{/* Behind the open menu, the page is out of reach, as behind a dialog. */}
				<div className="flex min-w-0 flex-1 flex-col" inert={menuOpen || undefined}>
					<div className="flex h-12 shrink-0 items-center gap-2 border-b px-2 md:hidden">
						<Button
							ref={openButtonRef}
							variant="ghost"
							size="icon"
							aria-label="Open menu"
							aria-expanded={menuOpen}
							aria-controls="workspace-menu"
							onClick={() => setMenuOpen(true)}
						>
							<Menu />
						</Button>
						<span className="truncate text-sm font-medium">{name}</span>
					</div>
					{/* Room under the demo bar, so it never covers a last row or a button. */}
					<main
						className={cn(
							"min-h-0 flex-1 overflow-y-auto",
							demoBar.visible && "pb-[calc(4.5rem+env(safe-area-inset-bottom))]",
						)}
					>
						{children}
					</main>
				</div>
			</div>
			{demo && <DemoBar bar={demoBar} />}
			{demo && <DemoWelcome />}
		</div>
	);
}

const navLink =
	"flex h-8 items-center gap-2 rounded-md px-2 text-sm text-foreground/80 hover:bg-accent hover:text-foreground";
const activeNavLink = "bg-accent font-medium text-foreground";

function Sidebar() {
	const { slug, userId } = useWorkspace();
	const actions = useWorkspaceActions();
	const { connection } = useSyncStatus();
	// A connection that failed for good loads nothing more, and the page says so.
	const issueComing =
		actions.issueWaiting && ["connecting", "live", "offline"].includes(connection);
	const teams = useTeams();
	const views = useSavedViews(userId);
	const proposalCount = useProposalCount();
	const unread = useUnreadInboxCount();
	const me = useMembersById().get(userId);
	const admin = isAdmin(useMyRole());
	const myIssuesCount = useFlag("my-issues-count");

	return (
		<>
			<div className="p-2">
				<WorkspaceMenu />
			</div>
			<div className="space-y-0.5 px-2">
				<button
					type="button"
					className={cn(navLink, "w-full")}
					onClick={actions.openCommandPalette}
				>
					<Search className="size-4" />
					Search
					<span className="ml-auto flex gap-0.5">
						<Kbd>{MOD_LABEL}</Kbd>
						<Kbd>K</Kbd>
					</span>
				</button>
				<button
					type="button"
					className={cn(navLink, "w-full")}
					onClick={() => actions.createIssue()}
				>
					<SquarePen className="size-4" />
					New issue
					{issueComing ? (
						<span className="ml-auto text-xs text-muted-foreground">Loading…</span>
					) : (
						<Kbd className="ml-auto">C</Kbd>
					)}
				</button>
				<Link
					to="/$workspace/overview"
					params={{ workspace: slug }}
					className={navLink}
					activeProps={{ className: activeNavLink }}
				>
					<LayoutDashboard className="size-4" />
					Overview
				</Link>
				<Link
					to="/$workspace/inbox"
					params={{ workspace: slug }}
					className={navLink}
					activeProps={{ className: activeNavLink }}
					aria-label={unread > 0 ? `Inbox, ${unread} unread` : undefined}
				>
					<Inbox className="size-4" />
					Inbox
					{unread > 0 && (
						<span className="ml-auto rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
							{unread}
						</span>
					)}
				</Link>
				<Link
					to="/$workspace/my-issues"
					params={{ workspace: slug }}
					className={navLink}
					activeProps={{ className: activeNavLink }}
				>
					<CircleUserRound className="size-4" />
					My issues
					{myIssuesCount && <OpenAssignedCount userId={userId} />}
				</Link>
				<Link
					to="/$workspace/projects"
					params={{ workspace: slug }}
					className={navLink}
					activeProps={{ className: activeNavLink }}
				>
					<Layers className="size-4" />
					Projects
				</Link>
				<Link
					to="/$workspace/proposals"
					params={{ workspace: slug }}
					className={navLink}
					activeProps={{ className: activeNavLink }}
				>
					<Bot className="size-4" />
					Proposals
					{proposalCount > 0 && (
						<span className="ml-auto rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
							{proposalCount}
						</span>
					)}
				</Link>
				<Link
					to="/$workspace/runs"
					params={{ workspace: slug }}
					className={navLink}
					activeProps={{ className: activeNavLink }}
				>
					<Activity className="size-4" />
					Runs
				</Link>
				<Link
					to="/$workspace/settings"
					params={{ workspace: slug }}
					className={navLink}
					activeProps={{ className: activeNavLink }}
				>
					<Settings className="size-4" />
					Settings
				</Link>
			</div>

			<div className="mt-6 min-h-0 flex-1 space-y-6 overflow-y-auto px-2">
				{views.length > 0 && (
					<nav aria-label="Views">
						<h2 className="flex h-7 items-center px-2 text-xs font-medium text-muted-foreground">
							Views
						</h2>
						<ul className="space-y-0.5">
							{views.map((view) => (
								<li key={view.id}>
									<Link
										to="/$workspace/view/$viewId"
										params={{ workspace: slug, viewId: view.id }}
										className={navLink}
										activeProps={{ className: activeNavLink }}
									>
										<Bookmark className="size-4 shrink-0 text-muted-foreground" />
										<span className="truncate">{view.name}</span>
										{view.ownerId !== null && (
											<Lock
												role="img"
												aria-label="Personal"
												className="ml-auto size-3 shrink-0 text-muted-foreground"
											/>
										)}
									</Link>
								</li>
							))}
						</ul>
					</nav>
				)}
				<nav aria-label="Teams">
					<div className="flex h-7 items-center justify-between px-2">
						<h2 className="text-xs font-medium text-muted-foreground">Teams</h2>
						{admin && (
							<Button
								variant="ghost"
								size="icon"
								className="size-6"
								aria-label="Create team"
								onClick={actions.createTeam}
							>
								<Plus />
							</Button>
						)}
					</div>
					<ul className="space-y-0.5">
						{teams.map((team) => (
							<li key={team.id}>
								<Link
									to="/$workspace/team/$teamKey"
									params={{ workspace: slug, teamKey: team.key }}
									className={navLink}
									// Not lit on the team's cycles page, whose own link is.
									activeOptions={{ exact: true }}
									activeProps={{ className: activeNavLink }}
								>
									<span className="w-9 shrink-0 font-mono text-xs text-foreground/80">
										{team.key}
									</span>
									<span className="truncate">{team.name}</span>
								</Link>
								{team.cycles && (
									<Link
										to="/$workspace/team/$teamKey/cycles"
										params={{ workspace: slug, teamKey: team.key }}
										className={cn(navLink, "pl-13")}
										activeProps={{ className: activeNavLink }}
										aria-label={`${team.name} cycles`}
									>
										<IterationCcw className="size-4 text-muted-foreground" />
										Cycles
									</Link>
								)}
							</li>
						))}
					</ul>
				</nav>
			</div>

			<div className="flex items-center gap-2 border-t p-3">
				<MemberAvatar member={me} className="size-6" />
				<div className="min-w-0 flex-1">
					<p className="truncate text-sm">{me?.name ?? "You"}</p>
					<SyncBadge />
				</div>
				<Button
					variant="ghost"
					size="icon"
					className="size-7"
					aria-label="Keyboard shortcuts"
					onClick={actions.showShortcuts}
				>
					<Keyboard />
				</Button>
			</div>
		</>
	);
}

/**
 * How many open issues are assigned to you, beside "My issues". Quieter than the inbox's count:
 * it says how much there is, not that something is new. Behind the `my-issues-count` flag, and
 * its own component so that nothing is counted while the flag is off.
 */
function OpenAssignedCount({ userId }: { userId: string }) {
	const count = useOpenAssignedCount(userId);
	if (count === 0) return null;
	return (
		<span className="ml-auto text-xs text-muted-foreground tabular-nums">
			<span aria-hidden="true">{count}</span>
			<span className="sr-only">({count} open)</span>
		</span>
	);
}

const LEGAL_ICONS = { notice: Scale, privacy: Shield, terms: FileText };

const TEXT = {
	invitationsWaiting: (count: number) =>
		count === 1 ? "1 workspace invitation waiting" : `${count} workspace invitations waiting`,
};

function WorkspaceMenu() {
	const { name, slug, legal, demo } = useWorkspace();
	const legalPages = legalEntries(legal);
	const admin = isAdmin(useMyRole());
	const client = useSyncClient();
	// A demo sandbox has no account of its own to be invited.
	const invitations = usePendingInvitationCount(!demo);

	async function signOut() {
		// A sign-out that failed leaves the session on this device: say so, and keep the replica.
		const result = await authClient.signOut();
		if (result.error) {
			toast.error("Could not sign out", { description: result.error.message });
			return;
		}
		// Close the replica first so its storage can be deleted.
		await client.close();
		clearPendingInvitations();
		// Workspace replicas are cached per user; leave nothing behind on a shared device.
		await forgetEverything();
		// A full load, so nothing the router kept for this person shows to the next one.
		loadFresh("/login");
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-accent"
				>
					<span className="flex size-5 items-center justify-center rounded bg-primary text-[11px] text-primary-foreground">
						{firstCharacter(name).toUpperCase()}
					</span>
					<span className="truncate">{name}</span>
					{invitations > 0 && (
						<span className="ml-auto size-2 shrink-0 rounded-full bg-primary">
							<span className="sr-only">{TEXT.invitationsWaiting(invitations)}</span>
						</span>
					)}
					<ChevronDown
						className={cn("size-4 text-muted-foreground", invitations === 0 && "ml-auto")}
					/>
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-56">
				<DropdownMenuLabel className="truncate text-xs text-muted-foreground">
					{name}
				</DropdownMenuLabel>
				{admin && (
					<DropdownMenuItem asChild>
						<Link
							to="/$workspace/settings/members"
							params={{ workspace: slug }}
							search={{ invite: true }}
						>
							<UserPlus />
							Invite people
						</Link>
					</DropdownMenuItem>
				)}
				<DropdownMenuItem asChild>
					<Link to="/$workspace/settings" params={{ workspace: slug }}>
						<Settings />
						Settings
					</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link to="/">
						<ArrowLeftRight />
						Switch workspace
						{invitations > 0 && (
							<span className="ml-auto text-xs text-muted-foreground tabular-nums">
								<span aria-hidden="true">{invitations}</span>
								<span className="sr-only">({TEXT.invitationsWaiting(invitations)})</span>
							</span>
						)}
					</Link>
				</DropdownMenuItem>
				{!demo && (
					<DropdownMenuItem asChild>
						<Link to="/settings/account">
							<UserRound />
							Your account
						</Link>
					</DropdownMenuItem>
				)}
				<DropdownMenuSeparator />
				{legalPages.map(({ kind, label, href }) => {
					const Icon = LEGAL_ICONS[kind];
					return (
						<DropdownMenuItem key={kind} asChild>
							<a href={href} target="_blank" rel="noreferrer">
								<Icon />
								{label}
							</a>
						</DropdownMenuItem>
					);
				})}
				{legalPages.length > 0 && <DropdownMenuSeparator />}
				<DropdownMenuItem onSelect={() => void signOut()}>
					<LogOut />
					Sign out
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
