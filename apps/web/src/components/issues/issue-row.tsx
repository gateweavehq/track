import type { Issue, IssueProperty, Member, Team } from "@gateweave/track-protocol";
import { Link } from "@tanstack/react-router";
import { forwardRef, memo, type ReactNode } from "react";
import { MemberAvatar } from "#/components/members/member-avatar";
import { Checkbox } from "#/components/ui/checkbox";
import { useWorkspace } from "#/components/workspace/context";
import { formatDateTime, formatShortDate } from "#/lib/dates";
import { issueKey } from "#/lib/issues";
import { useUpdateIssue } from "#/lib/mutations";
import type { ProjectProgress } from "#/lib/projects";
import { useIssueStatus } from "#/lib/queries";
import { cn } from "#/lib/utils";
import { BlockedMark } from "./blocked-mark";
import { useDraggableIssue } from "./dnd";
import { DropIndicator } from "./drop-indicator";
import { LabelChips } from "./labels";
import { PRIORITY_META, PriorityIcon, StatusIcon } from "./meta";
import { AssigneePicker, PriorityPicker, StatusPicker } from "./pickers";
import { DueDate, Estimate } from "./schedule";
import { SubIssueCount } from "./sub-issue-count";

export type IssueField =
	| "status"
	| "priority"
	| "assignee"
	| "project"
	| "cycle"
	| "parent"
	| "labels"
	| "estimate";

interface IssueRowProps {
	issue: Issue;
	team: Team | undefined;
	assignee: Member | undefined;
	/** Its sub-issues' progress, if it has any. */
	subIssues: ProjectProgress | undefined;
	/** Whether an open issue blocks it. */
	blocked: boolean;
	/** The properties to show; the title is always shown. */
	properties: ReadonlySet<IssueProperty>;
	selected: boolean;
	/** Whether it is among the issues picked to change together. */
	checked: boolean;
	/** Whether any issue in the list is picked, so every row shows its checkbox. */
	checking: boolean;
	/** Picks or unpicks it; with Shift, everything between it and the last one picked too. */
	onCheck: (issueId: string, range: boolean) => void;
	/** The property menu open on this row, if any. */
	menu: IssueField | null;
	onMenuChange: (issueId: string, menu: IssueField | null) => void;
	onSelect: (issueId: string) => void;
	registerRow: (issueId: string, link: HTMLAnchorElement | null) => void;
	/** Where it is in the whole list, counting from 1, which renders only the rows near the screen. */
	position: number;
	/** How many entries the whole list has. */
	setSize: number;
}

/**
 * One issue in a list. The title link stretches over the whole row, so the row opens the issue
 * from anywhere, while the property buttons sit above it and open their menus instead. Rows can
 * be dragged to reorder them or to move them to another status.
 */
export const IssueRow = memo(function IssueRow({
	issue,
	team,
	assignee,
	subIssues,
	blocked,
	properties,
	selected,
	checked,
	checking,
	onCheck,
	menu,
	onMenuChange,
	onSelect,
	registerRow,
	position,
	setSize,
}: IssueRowProps) {
	const { slug } = useWorkspace();
	const update = useUpdateIssue();
	const issueStatus = useIssueStatus(issue);
	const key = issueKey(team, issue);
	const [rowRef, drag] = useDraggableIssue<HTMLLIElement>(issue.id);
	const menuProps = (field: IssueField) => ({
		open: menu === field,
		onOpenChange: (open: boolean) => onMenuChange(issue.id, open ? field : null),
	});

	return (
		<li
			ref={rowRef}
			// oxlint-disable-next-line jsx-a11y/no-redundant-roles -- explicit, as Safari drops list semantics under list-style: none
			role="listitem"
			aria-posinset={position}
			aria-setsize={setSize}
			data-selected={selected}
			data-checked={checked}
			className={cn(
				"group relative flex h-10 items-center gap-2 border-b px-3 text-sm last:border-b-0 hover:bg-accent/40 data-[checked=true]:bg-accent/60 data-[selected=true]:bg-accent sm:px-4",
				drag.dragging && "opacity-40",
			)}
		>
			{drag.edge && <DropIndicator edge={drag.edge} />}
			<Checkbox
				checked={checked}
				aria-label={`Select ${key}`}
				onClick={(event) => {
					// Toggled here, with the Shift key in hand, rather than by Radix.
					event.preventDefault();
					onCheck(issue.id, event.shiftKey);
				}}
				className={cn(
					"relative z-10 border-muted-foreground/60",
					!checking &&
						!checked &&
						"opacity-0 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100",
				)}
			/>
			{properties.has("priority") && (
				<PriorityPicker
					value={issue.priority}
					onChange={(priority) => update(issue, { priority })}
					{...menuProps("priority")}
				>
					<RowButton label={`Priority: ${PRIORITY_META[issue.priority].label}`}>
						<PriorityIcon priority={issue.priority} />
					</RowButton>
				</PriorityPicker>
			)}
			{properties.has("id") && (
				<span
					aria-hidden
					className="hidden w-16 shrink-0 font-mono text-xs text-muted-foreground tabular-nums sm:block"
				>
					{key}
				</span>
			)}
			{properties.has("status") && (
				<StatusPicker
					teamId={issue.teamId}
					value={issue.status}
					onChange={(status) => update(issue, { status })}
					{...menuProps("status")}
				>
					<RowButton label={`Status: ${issueStatus.name}`}>
						<StatusIcon status={issueStatus} />
					</RowButton>
				</StatusPicker>
			)}
			<Link
				ref={(link) => registerRow(issue.id, link)}
				to="/$workspace/issue/$issueKey"
				params={{ workspace: slug, issueKey: key }}
				onFocus={() => onSelect(issue.id)}
				draggable={false}
				className="min-w-0 flex-1 truncate outline-none after:absolute after:inset-0"
			>
				<span className="sr-only">{key} </span>
				{issue.title}
			</Link>
			{properties.has("labels") && (
				<LabelChips labelIds={issue.labelIds} max={2} className="hidden shrink-0 lg:flex" />
			)}
			<BlockedMark blocked={blocked} />
			{properties.has("subIssues") && (
				<SubIssueCount progress={subIssues} className="hidden sm:inline-flex" />
			)}
			{properties.has("estimate") && (
				<Estimate estimate={issue.estimate} className="hidden sm:inline-flex" />
			)}
			{properties.has("dueDate") && <DueDate issue={issue} />}
			{properties.has("created") && (
				<time
					dateTime={new Date(issue.createdAt).toISOString()}
					title={`Created ${formatDateTime(issue.createdAt)}`}
					className="hidden shrink-0 text-xs text-muted-foreground md:block"
				>
					{formatShortDate(issue.createdAt)}
				</time>
			)}
			{properties.has("assignee") && (
				<AssigneePicker
					value={issue.assigneeId}
					onChange={(assigneeId) => update(issue, { assigneeId })}
					{...menuProps("assignee")}
				>
					<RowButton label={assignee ? `Assignee: ${assignee.name}` : "Assign"}>
						<MemberAvatar member={assignee} />
					</RowButton>
				</AssigneePicker>
			)}
		</li>
	);
});

/** A small icon button that opens a property menu, kept above a row's or card's stretched link. */
export const RowButton = forwardRef<HTMLButtonElement, { label: string; children: ReactNode }>(
	function RowButton({ label, children, ...props }, ref) {
		return (
			<button
				ref={ref}
				type="button"
				aria-label={label}
				title={label}
				className="relative z-10 flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
				{...props}
			>
				{children}
			</button>
		);
	},
);
