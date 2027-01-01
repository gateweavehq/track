import type { ActiveIssue, Team } from "@gateweave/track-protocol";
import { isClosedCategory, teamTimeZone } from "@gateweave/track-protocol";
import { useSyncClient } from "@gateweave/track-sync-client/react";
import { Link, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronRight, Gauge, Layers, ListTree, Pencil, Trash } from "lucide-react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { CycleIcon } from "#/components/cycles/meta";
import { useReadOnView } from "#/components/inbox/hooks";
import { SubscribeButton } from "#/components/inbox/subscribe-button";
import { Markdown } from "#/components/markdown";
import { MemberAvatar } from "#/components/members/member-avatar";
import { useMentions } from "#/components/mention-menu";
import { ProjectStatusIcon } from "#/components/projects/meta";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { PopoverAlign } from "#/components/ui/popover";
import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";
import { actorName } from "#/lib/actors";
import { cycleName, stateIn } from "#/lib/cycles";
import { formatDateTime, formatRelative } from "#/lib/dates";
import { useHotkeys } from "#/lib/hotkeys";
import { estimateLabel, isIssueOverdue, issueKey } from "#/lib/issues";
import { send, useUpdateIssue } from "#/lib/mutations";
import {
	useCycle,
	useIssueById,
	useIssueStatus,
	useMembersById,
	useProject,
	useRulesById,
	useTeamsById,
} from "#/lib/queries";
import { cn } from "#/lib/utils";
import { ArchiveIssueButton } from "./archive";
import { AttachButton, useAttachFiles } from "./attach-files";
import { CopyIssueLinkButton } from "./copy-issue-link-button";
import { DateField } from "./date-field";
import { FlowsReview } from "./flows-review";
import { IntakeNotice, RequesterNote } from "./intake";
import { IssueActivity } from "./issue-activity";
import { ParentPicker } from "./issue-picker";
import { IssueProposals } from "./issue-proposals";
import type { IssueField } from "./issue-row";
import { LabelChips, LabelPicker } from "./labels";
import { PRIORITY_META, PriorityIcon, StatusIcon } from "./meta";
import {
	AssigneePicker,
	CyclePicker,
	EstimatePicker,
	PriorityPicker,
	ProjectPicker,
	StatusPicker,
} from "./pickers";
import { CopyBranchButton, PullRequests } from "./pull-requests";
import { Relations } from "./relations";
import { RunnerApproval } from "./runner-approval";
import { Runs } from "./runs";
import { SubIssues } from "./sub-issues";

export function IssueDetail({ issue, team }: { issue: ActiveIssue; team: Team }) {
	const { slug, demo } = useWorkspace();
	const admin = isAdmin(useMyRole());
	const navigate = useNavigate();
	const router = useRouter();
	const canGoBack = useCanGoBack();
	const update = useUpdateIssue();
	const issueStatus = useIssueStatus(issue);
	const timeZone = teamTimeZone(team);
	const members = useMembersById();
	const rules = useRulesById();
	const [menu, setMenu] = useState<IssueField | null>(null);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const key = issueKey(team, issue);
	const assignee = issue.assigneeId ? members.get(issue.assigneeId) : undefined;
	const project = useProject(issue.projectId ?? "");
	const cycle = useCycle(issue.cycleId ?? "");
	const parent = useIssueById(issue.parentId);
	const teams = useTeamsById();
	const parentKey = parent ? issueKey(teams.get(parent.teamId), parent) : null;
	const dueDateRef = useRef<HTMLInputElement>(null);

	function back() {
		if (canGoBack) router.history.back();
		else
			void navigate({
				to: "/$workspace/team/$teamKey",
				params: { workspace: slug, teamKey: team.key },
			});
	}
	useReadOnView(issue.id);
	useHotkeys({
		s: () => setMenu("status"),
		p: () => setMenu("priority"),
		a: () => setMenu("assignee"),
		l: () => setMenu("labels"),
		d: () => openDatePicker(dueDateRef.current),
		e: () => setMenu("estimate"),
		Escape: back,
	});

	const menuProps = (field: IssueField) => ({
		open: menu === field,
		onOpenChange: (open: boolean) => setMenu(open ? field : null),
	});

	return (
		<div className="flex min-h-full flex-col">
			<header className="flex h-12 shrink-0 items-center gap-1.5 border-b px-4 text-sm">
				<Link
					to="/$workspace/team/$teamKey"
					params={{ workspace: slug, teamKey: team.key }}
					className="text-muted-foreground hover:text-foreground"
				>
					{team.name}
				</Link>
				<ChevronRight className="size-4 text-muted-foreground" />
				<span className="font-mono text-xs">{key}</span>
				<div className="ml-auto" />
				<CopyIssueLinkButton issueKey={key} />
				<CopyBranchButton issueKey={key} title={issue.title} />
				<SubscribeButton issueId={issue.id} />
				{!issue.intake && (
					<ArchiveIssueButton issue={issue} closed={isClosedCategory(issueStatus.category)} />
				)}
				<Button
					variant="ghost"
					size="icon"
					className="size-8"
					aria-label="Delete issue"
					onClick={() => setConfirmDelete(true)}
				>
					<Trash />
				</Button>
			</header>

			<div className="flex flex-1 flex-col lg:flex-row">
				<article className="min-w-0 space-y-4 px-6 py-8 lg:flex-1 lg:px-12">
					<IntakeNotice issue={issue} team={team} />
					<RequesterNote issue={issue} />
					{parent && parentKey && (
						<Link
							to="/$workspace/issue/$issueKey"
							params={{ workspace: slug, issueKey: parentKey }}
							className="flex w-fit max-w-full items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
						>
							<ListTree className="size-4 shrink-0" />
							{/* The spaces keep the words apart in the link's accessible name. */}
							<span className="shrink-0">Sub-issue of </span>
							<span className="shrink-0 font-mono text-xs">{parentKey} </span>
							<span className="truncate">{parent.title}</span>
						</Link>
					)}
					<TitleField issue={issue} />
					<DescriptionField issue={issue} />
					{/* Empty, each is a button, and the two sit side by side. */}
					<div className="flex flex-wrap items-start gap-x-2 gap-y-4 [&>section]:basis-full">
						<SubIssues issue={issue} />
						<Relations issue={issue} />
					</div>
					<PullRequests issue={issue} />
					<Runs issue={issue} />
					<IssueProposals issue={issue} />
					<IssueActivity issue={issue} />
				</article>

				<aside
					aria-label="Properties"
					className="shrink-0 space-y-1 border-t p-4 lg:w-72 lg:border-t-0 lg:border-l"
				>
					<PopoverAlign value="end">
						<Property label="Status">
							<StatusPicker
								teamId={issue.teamId}
								value={issue.status}
								onChange={(status) => update(issue, { status })}
								{...menuProps("status")}
							>
								<PropertyButton>
									<StatusIcon status={issueStatus} />
									{issueStatus.name}
								</PropertyButton>
							</StatusPicker>
						</Property>
						<Property label="Priority">
							<PriorityPicker
								value={issue.priority}
								onChange={(priority) => update(issue, { priority })}
								{...menuProps("priority")}
							>
								<PropertyButton>
									<PriorityIcon priority={issue.priority} />
									{PRIORITY_META[issue.priority].label}
								</PropertyButton>
							</PriorityPicker>
						</Property>
						<Property label="Assignee">
							<AssigneePicker
								value={issue.assigneeId}
								onChange={(assigneeId) => update(issue, { assigneeId })}
								{...menuProps("assignee")}
							>
								<PropertyButton>
									<MemberAvatar member={assignee} className="size-4" />
									{assignee?.name ?? "Unassigned"}
								</PropertyButton>
							</AssigneePicker>
						</Property>
						{/* Work runs are off on the demo, and a runner only takes an agent's assignment. */}
						{admin && !demo && !issue.intake && assignee?.role === "agent" && (
							<Property label="Runner">
								<RunnerApproval key={assignee.id} issue={issue} issueKey={key}>
									{(summary) => <PropertyButton>{summary}</PropertyButton>}
								</RunnerApproval>
							</Property>
						)}
						{!demo &&
							!issue.intake &&
							typeof window !== "undefined" &&
							window.location.origin === "https://track-staging.gateweave.com" && (
								<FlowsReview workspace={slug} issueId={issue.id} />
							)}
						<Property label="Project">
							<ProjectPicker
								value={issue.projectId}
								onChange={(projectId) => update(issue, { projectId })}
								{...menuProps("project")}
							>
								<PropertyButton>
									{project ? (
										<>
											<ProjectStatusIcon status={project.status} />
											<span className="truncate">{project.name}</span>
										</>
									) : (
										<>
											<Layers className="size-4 text-muted-foreground" />
											<span className="text-muted-foreground">No project</span>
										</>
									)}
								</PropertyButton>
							</ProjectPicker>
						</Property>
						{/* Only teams that work in cycles plan issues into them. */}
						{(team.cycles || cycle) && (
							<Property label="Cycle">
								<CyclePicker
									teamId={team.id}
									value={issue.cycleId}
									onChange={(cycleId) => update(issue, { cycleId })}
									{...menuProps("cycle")}
								>
									<PropertyButton>
										{cycle ? (
											<>
												<CycleIcon state={stateIn(cycle, team, Date.now())} />
												<span className="truncate">{cycleName(cycle)}</span>
											</>
										) : (
											<>
												<CycleIcon />
												<span className="text-muted-foreground">No cycle</span>
											</>
										)}
									</PropertyButton>
								</CyclePicker>
							</Property>
						)}
						<Property label="Parent">
							<ParentPicker
								issue={issue}
								value={issue.parentId}
								onChange={(parentId) => update(issue, { parentId })}
								{...menuProps("parent")}
							>
								<PropertyButton>
									<ListTree className="size-4 shrink-0 text-muted-foreground" />
									{parent && parentKey ? (
										<span className="truncate">
											<span className="font-mono text-xs text-muted-foreground">{parentKey}</span>{" "}
											{parent.title}
										</span>
									) : (
										<span className="text-muted-foreground">No parent</span>
									)}
								</PropertyButton>
							</ParentPicker>
						</Property>
						<Property label="Labels">
							<LabelPicker issue={issue} {...menuProps("labels")}>
								<PropertyButton className="h-auto min-h-8 py-1.5">
									{issue.labelIds.length > 0 ? (
										<LabelChips labelIds={issue.labelIds} className="flex-wrap" />
									) : (
										<span className="text-muted-foreground">Add labels</span>
									)}
								</PropertyButton>
							</LabelPicker>
						</Property>
						<Property label="Start date">
							<DateField
								label="Start date"
								value={issue.startDate}
								max={issue.dueDate}
								onChange={(startDate) => update(issue, { startDate })}
							/>
						</Property>
						<Property label="Due date">
							<DateField
								label="Due date"
								value={issue.dueDate}
								min={issue.startDate}
								overdue={isIssueOverdue(
									issue,
									isClosedCategory(issueStatus.category),
									new Date(),
									timeZone,
								)}
								timeZone={timeZone}
								inputRef={dueDateRef}
								onChange={(dueDate) => update(issue, { dueDate })}
							/>
						</Property>
						<Property label="Estimate">
							<EstimatePicker
								value={issue.estimate}
								onChange={(estimate) => update(issue, { estimate })}
								{...menuProps("estimate")}
							>
								<PropertyButton>
									<Gauge className="size-4 text-muted-foreground" />
									{issue.estimate === null ? (
										<span className="text-muted-foreground">No estimate</span>
									) : (
										estimateLabel(issue.estimate)
									)}
								</PropertyButton>
							</EstimatePicker>
						</Property>
						<dl className="space-y-2 pt-4 text-xs text-muted-foreground">
							<div className="flex justify-between gap-2 px-2">
								<dt>Created by</dt>
								<dd className="truncate text-foreground/80">
									{actorName(issue.creatorId, members, rules)}
								</dd>
							</div>
							<div className="flex justify-between gap-2 px-2">
								<dt>Created</dt>
								<dd title={formatDateTime(issue.createdAt)}>{formatRelative(issue.createdAt)}</dd>
							</div>
							<div className="flex justify-between gap-2 px-2">
								<dt>Updated</dt>
								<dd title={formatDateTime(issue.updatedAt)}>{formatRelative(issue.updatedAt)}</dd>
							</div>
						</dl>
					</PopoverAlign>
				</aside>
			</div>

			{confirmDelete && (
				<DeleteIssueDialog
					issue={issue}
					issueKey={key}
					onClose={() => setConfirmDelete(false)}
					onDeleted={() =>
						navigate({
							to: "/$workspace/team/$teamKey",
							params: { workspace: slug, teamKey: team.key },
							replace: true,
						})
					}
				/>
			)}
		</div>
	);
}

/** The id of the label of the property a button changes, so that the button is named by it too. */
const PropertyLabel = createContext<string | undefined>(undefined);

function Property({ label, children }: { label: string; children: ReactNode }) {
	const labelId = useId();
	return (
		<div className="flex items-center gap-2">
			<span id={labelId} className="w-20 shrink-0 px-2 text-xs text-muted-foreground">
				{label}
			</span>
			<div className="min-w-0 flex-1">
				<PropertyLabel.Provider value={labelId}>{children}</PropertyLabel.Provider>
			</div>
		</div>
	);
}

function PropertyButton({
	children,
	className,
	...props
}: {
	children: ReactNode;
	className?: string;
}) {
	const labelId = useContext(PropertyLabel);
	const ownId = useId();
	return (
		<Button
			variant="ghost"
			size="sm"
			className={cn("h-8 w-full justify-start gap-2 px-2 font-normal", className)}
			// Its value, then the property it changes: "Backlog Status", not "Backlog" alone.
			id={ownId}
			aria-labelledby={labelId ? `${ownId} ${labelId}` : undefined}
			{...props}
		>
			{children}
		</Button>
	);
}

/** Focuses a date input and opens its calendar, where the browser allows that. */
function openDatePicker(input: HTMLInputElement | null) {
	if (!input) return;
	input.focus();
	try {
		input.showPicker();
	} catch {
		// Some browsers refuse without a click; the focused field still takes typing.
	}
}

/**
 * Local text while the user edits a field, so live updates from others do not overwrite what
 * they are typing. The edit is based on the version the user started from, so the server can
 * reject it if someone else changed the same field in the meantime.
 */
function useFieldDraft(
	value: string,
	version: number,
	save: (next: string, baseVersion: number) => void,
	idleMs?: number,
) {
	const [draft, setDraftState] = useState<string | null>(null);
	// Event handlers read the draft from a ref: blur can follow a cancel before React re-renders.
	const draftRef = useRef<string | null>(null);
	const base = useRef(version);
	const latest = useRef({ value, version, save });
	latest.current = { value, version, save };

	const setDraft = (next: string | null) => {
		draftRef.current = next;
		setDraftState(next);
	};
	const flush = useCallback(() => {
		const current = draftRef.current;
		if (current !== null && current !== latest.current.value)
			latest.current.save(current, base.current);
	}, []);

	useEffect(() => {
		if (draft === null || idleMs === undefined) return;
		const timer = setTimeout(flush, idleMs);
		return () => clearTimeout(timer);
	}, [draft, idleMs, flush]);

	// Leaving the page does not blur the field, so save what was typed on the way out.
	useEffect(() => flush, [flush]);

	return {
		value: draft ?? value,
		start() {
			if (draftRef.current !== null) return;
			base.current = latest.current.version;
			setDraft(latest.current.value);
		},
		change: (next: string) => setDraft(next),
		finish() {
			flush();
			setDraft(null);
		},
		cancel: () => setDraft(null),
	};
}

function TitleField({ issue }: { issue: ActiveIssue }) {
	const update = useUpdateIssue();
	const field = useFieldDraft(issue.title, issue.version, (next, baseVersion) => {
		if (next.trim()) update(issue, { title: next.trim() }, baseVersion);
	});

	return (
		<textarea
			value={field.value}
			onFocus={field.start}
			onChange={(event) => field.change(event.target.value)}
			onBlur={field.finish}
			onKeyDown={(event) => {
				// A title is one line: Enter saves it, Escape throws the edit away.
				if (event.key === "Enter") {
					event.preventDefault();
					event.currentTarget.blur();
				} else if (event.key === "Escape") {
					field.cancel();
					event.currentTarget.blur();
				}
			}}
			aria-label="Title"
			rows={1}
			maxLength={512}
			className="field-sizing-content w-full resize-none bg-transparent text-2xl font-semibold tracking-tight outline-none"
		/>
	);
}

function DescriptionField({ issue }: { issue: ActiveIssue }) {
	const update = useUpdateIssue();
	const field = useFieldDraft(
		issue.description ?? "",
		issue.version,
		(next, baseVersion) => update(issue, { description: next.trim() ? next : null }, baseVersion),
		// Save while the user pauses, so a closed tab loses at most a moment of typing.
		1000,
	);

	const [editing, setEditing] = useState(false);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const insert = (next: string) => {
		field.start();
		field.change(next);
	};
	const files = useAttachFiles(textarea, insert);
	const mentions = useMentions(textarea, insert);

	// Opening the editor from the rendered text puts the caret at its end.
	useEffect(() => {
		const element = textarea.current;
		if (!editing || !element || document.activeElement === element) return;
		element.focus();
		element.setSelectionRange(element.value.length, element.value.length);
	}, [editing]);

	if (!editing && field.value.trim()) {
		return (
			<div className="group/description relative">
				{/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a click in the text is a shortcut; the edit button is the way for keyboards */}
				<div
					className="cursor-text pr-8"
					onClick={(event) => {
						// Links do what links do, and selecting text is not asking to edit it.
						if (event.target instanceof Element && event.target.closest("a, input")) return;
						if (window.getSelection()?.toString()) return;
						setEditing(true);
					}}
				>
					<Markdown source={field.value} />
				</div>
				<Button
					variant="ghost"
					size="icon"
					aria-label="Edit description"
					title="Edit description"
					className="absolute top-0 right-0 size-7 text-muted-foreground opacity-0 group-hover/description:opacity-100 focus-visible:opacity-100"
					onClick={() => setEditing(true)}
				>
					<Pencil />
				</Button>
			</div>
		);
	}

	return (
		<div>
			<div className="relative">
				<textarea
					ref={textarea}
					value={field.value}
					onFocus={() => {
						field.start();
						setEditing(true);
					}}
					onChange={(event) => {
						field.change(event.target.value);
						mentions.update(event.currentTarget);
					}}
					onSelect={(event) => mentions.update(event.currentTarget)}
					onBlur={() => {
						mentions.close();
						// The window losing focus, to the file picker or another app, is not leaving the
						// field. Focus comes back here with the window; the draft saves meanwhile.
						if (!document.hasFocus()) return;
						field.finish();
						setEditing(false);
					}}
					onKeyDown={(event) => {
						if (mentions.onKeyDown(event)) return;
						if (event.key === "Escape") event.currentTarget.blur();
					}}
					{...files?.handlers}
					{...mentions.aria}
					placeholder="Add a description…"
					aria-label="Description"
					className="field-sizing-content min-h-40 w-full resize-none bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
				/>
				{mentions.menu}
			</div>
			{editing && (
				<div className="flex items-center gap-1 text-xs text-muted-foreground">
					{files && <AttachButton label="Attach files to the description" onFiles={files.attach} />}
					<span>
						Markdown. Type @ to mention someone{files && ", paste or drop files to attach them"}.
					</span>
				</div>
			)}
		</div>
	);
}

function DeleteIssueDialog({
	issue,
	issueKey: key,
	onClose,
	onDeleted,
}: {
	issue: ActiveIssue;
	issueKey: string;
	onClose: () => void;
	onDeleted: () => void;
}) {
	const client = useSyncClient();

	function onDelete() {
		if (send(client, { name: "issue.delete", args: { id: issue.id } })) onDeleted();
		onClose();
	}

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-sm">
				<DialogHeader>
					<DialogTitle>Delete {key}?</DialogTitle>
					<DialogDescription>
						“{issue.title}” will be deleted for everyone in the workspace. Attached files stay
						stored, and members of the workspace can still open their links.
					</DialogDescription>
				</DialogHeader>
				<DialogFooter className="gap-2">
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button variant="destructive" onClick={onDelete}>
						Delete issue
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
