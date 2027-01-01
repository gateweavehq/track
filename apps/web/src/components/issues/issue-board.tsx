import type { Issue, IssueDisplay, IssueProperty, Member, Team } from "@gateweave/track-protocol";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import {
	memo,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { MemberAvatar } from "#/components/members/member-avatar";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
	type IssueDefaults,
	useWorkspace,
	useWorkspaceActions,
} from "#/components/workspace/context";
import { groupByOf, orderByOf, shownProperties } from "#/lib/display";
import { groupFields, groupIssues, type IssueGroup } from "#/lib/grouping";
import { useHotkeys } from "#/lib/hotkeys";
import { issueKey } from "#/lib/issues";
import { useUpdateIssue } from "#/lib/mutations";
import type { ProjectProgress } from "#/lib/projects";
import {
	useBlockedIssueIds,
	useIssueStatus,
	useMembersById,
	useProjectsById,
	useStatuses,
	useSubIssueProgress,
	useTeamsById,
} from "#/lib/queries";
import { groupingTeams } from "#/lib/statuses";
import { cn } from "#/lib/utils";
import { BlockedMark } from "./blocked-mark";
import { BulkBar, type BulkField } from "./bulk-bar";
import { useDragAutoScroll, useDraggableIssue, useIssueDropZone, useIssueMoves } from "./dnd";
import { DropIndicator } from "./drop-indicator";
import { GroupIcon, useGroupName } from "./group-label";
import { type IssueField, RowButton } from "./issue-row";
import { LabelChips } from "./labels";
import { PRIORITY_META, PriorityIcon, StatusIcon } from "./meta";
import { AssigneePicker, PriorityPicker, StatusPicker } from "./pickers";
import { useItemsOnScreen } from "./rows-on-screen";
import { DueDate, Estimate } from "./schedule";
import { useIssueSelection } from "./selection";
import { SubIssueCount } from "./sub-issue-count";

/** The space between cards, in pixels. Drop indicators sit in the middle of it. */
const CARD_GAP = 8;
/** A card's height until one has been measured: a title on one line and one row of properties. */
const DEFAULT_CARD_HEIGHT = 76;

/**
 * Issues in one column per group (by status unless the display options say otherwise). Cards are
 * dragged within and between columns. From the keyboard, J/K and H/L (or the arrow keys) move the
 * selection, Alt with the arrow keys moves the selected card, and S, P and A change its status,
 * priority and assignee.
 */
export function IssueBoard({
	issues,
	display,
	defaults,
	empty,
}: {
	issues: Issue[];
	/** How to group and order the issues, and which of their properties to show. */
	display: IssueDisplay;
	/** Values for issues created from this board, such as its team. */
	defaults: IssueDefaults;
	/** Shown when there are no issues at all. */
	empty: ReactNode;
}) {
	const teams = useTeamsById();
	const members = useMembersById();
	const subIssues = useSubIssueProgress();
	const blocked = useBlockedIssueIds();
	const projects = useProjectsById();
	const orderBy = orderByOf(display);
	const groupBy = groupByOf(display);
	const properties = useMemo(() => shownProperties(display), [display]);
	const statuses = useStatuses();
	const teamIds = useMemo(
		() => groupingTeams(issues, teams, defaults.teamId),
		[issues, teams, defaults.teamId],
	);
	const columns = useMemo(
		() => groupIssues(issues, groupBy, orderBy, "board", { members, projects, statuses, teamIds }),
		[issues, groupBy, orderBy, members, projects, statuses, teamIds],
	);
	const moveIssue = useIssueMoves(columns, orderBy === "manual");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [menu, setMenu] = useState<{ issueId: string; field: IssueField } | null>(null);
	const cards = useRef(new Map<string, HTMLAnchorElement>());
	const scrollerRef = useRef<HTMLDivElement>(null);
	useDragAutoScroll(scrollerRef, issues.length > 0);

	// Cards are picked in reading order: down each column, then the next one.
	const shown = useMemo(() => columns.flatMap((group) => group.issues), [columns]);
	const selection = useIssueSelection(shown);
	const { checkedIds, checking, onCheck } = selection;

	// Each column draws only the cards near its visible part. A card the keyboard moves to that is
	// not drawn yet is scrolled to by its column, and focused once it renders.
	const reveals = useRef(new Map<string, (index: number) => void>());
	const pendingFocus = useRef<string | null>(null);
	// A move focuses its card after the board has drawn it in its new column, from a callback made
	// before: that must look in the columns as they are now.
	const currentColumns = useRef(columns);
	useLayoutEffect(() => {
		currentColumns.current = columns;
	}, [columns]);
	const registerReveal = useCallback((key: string, reveal: ((index: number) => void) | null) => {
		if (reveal) reveals.current.set(key, reveal);
		else reveals.current.delete(key);
	}, []);
	const registerCard = useCallback((issueId: string, link: HTMLAnchorElement | null) => {
		if (!link) {
			cards.current.delete(issueId);
			return;
		}
		cards.current.set(issueId, link);
		if (pendingFocus.current === issueId) {
			pendingFocus.current = null;
			link.focus();
		}
	}, []);
	const onMenuChange = useCallback((issueId: string, field: IssueField | null) => {
		setMenu(field ? { issueId, field } : null);
	}, []);

	/** The selected card's column and row, if it is on the board. */
	function position() {
		for (const [column, group] of columns.entries()) {
			const row = group.issues.findIndex((issue) => issue.id === selectedId);
			if (row !== -1) return { column, row };
		}
		return null;
	}

	function focusCard(issueId: string) {
		pendingFocus.current = null;
		const link = cards.current.get(issueId);
		if (link) {
			link.focus();
			return;
		}
		for (const group of currentColumns.current) {
			const index = group.issues.findIndex((issue) => issue.id === issueId);
			if (index === -1) continue;
			pendingFocus.current = issueId;
			reveals.current.get(group.key)?.(index);
			// A card that does not render after all, such as one just moved away, must not take focus
			// later, when somebody scrolls to it.
			setTimeout(() => {
				if (pendingFocus.current === issueId) pendingFocus.current = null;
			}, 1000);
			return;
		}
	}

	function selectVertical(step: 1 | -1) {
		const at = position();
		if (!at) {
			const first = columns.find((group) => group.issues.length > 0)?.issues[0];
			if (first) focusCard(first.id);
			return;
		}
		const next = columns[at.column]?.issues[at.row + step];
		if (next) focusCard(next.id);
	}

	function selectHorizontal(step: 1 | -1) {
		const at = position();
		if (!at) {
			selectVertical(1);
			return;
		}
		// Skip empty columns, and keep the row as far as the next column allows.
		for (let column = at.column + step; column >= 0 && column < columns.length; column += step) {
			const target = columns[column]?.issues ?? [];
			const next = target[Math.min(at.row, target.length - 1)];
			if (next) {
				focusCard(next.id);
				return;
			}
		}
	}

	function moveSelected(columnStep: -1 | 0 | 1, rowStep: -1 | 0 | 1) {
		const at = position();
		if (!at) return;
		const issue = columns[at.column]?.issues[at.row];
		const target = columns[at.column + columnStep];
		if (!issue || !target) return;
		// Within a column, positions count the other cards, so one step is index ± 1. Into
		// another column, the card keeps its row.
		const index = columnStep === 0 ? at.row + rowStep : at.row;
		if (moveIssue(issue, target.key, index)) {
			// Moving a card moves or remounts its element, which drops its focus.
			requestAnimationFrame(() => focusCard(issue.id));
		}
	}

	function openMenu(field: BulkField) {
		if (checking) selection.openMenu(field);
		else if (selectedId && position()) setMenu({ issueId: selectedId, field });
	}

	function checkSelected(range: boolean) {
		if (selectedId && position()) onCheck(selectedId, range);
	}
	const extendToSelected = () => checkSelected(true);
	const uncheckAll = () => {
		if (checking) selection.clear();
	};

	const down = () => selectVertical(1);
	const up = () => selectVertical(-1);
	const left = () => selectHorizontal(-1);
	const right = () => selectHorizontal(1);
	useHotkeys({
		j: down,
		ArrowDown: down,
		k: up,
		ArrowUp: up,
		h: left,
		ArrowLeft: left,
		l: right,
		ArrowRight: right,
		"alt+ArrowDown": () => moveSelected(0, 1),
		"alt+ArrowUp": () => moveSelected(0, -1),
		"alt+ArrowLeft": () => moveSelected(-1, 0),
		"alt+ArrowRight": () => moveSelected(1, 0),
		s: () => openMenu("status"),
		p: () => openMenu("priority"),
		a: () => openMenu("assignee"),
		x: () => checkSelected(false),
		X: extendToSelected,
		Escape: uncheckAll,
	});

	if (issues.length === 0) return empty;

	return (
		<div ref={scrollerRef} className="flex h-full gap-3 overflow-x-auto p-3">
			{columns.map((group) => (
				<BoardColumn
					key={group.key}
					group={group}
					defaults={defaults}
					registerReveal={registerReveal}
					renderCard={(issue) => (
						<IssueCard
							key={issue.id}
							issue={issue}
							team={teams.get(issue.teamId)}
							assignee={issue.assigneeId ? members.get(issue.assigneeId) : undefined}
							subIssues={subIssues.get(issue.id)}
							blocked={blocked.has(issue.id)}
							properties={properties}
							selected={issue.id === selectedId}
							checked={checkedIds.has(issue.id)}
							checking={checking}
							onCheck={onCheck}
							menu={menu?.issueId === issue.id ? menu.field : null}
							onMenuChange={onMenuChange}
							onSelect={setSelectedId}
							registerCard={registerCard}
						/>
					)}
				/>
			))}
			<BulkBar selection={selection} total={shown.length} />
		</div>
	);
}

/**
 * A column of cards. Dropping an issue on the column, outside any card, puts it at the end.
 *
 * Only the cards near the column's visible part render, as in the list: spacers keep its height
 * and scroll position, and each card says where it is in the whole column, for screen readers.
 * Cards differ in height, so each is measured once it renders; the rest count as the average.
 */
function BoardColumn({
	group,
	defaults,
	renderCard,
	registerReveal,
}: {
	group: IssueGroup;
	defaults: IssueDefaults;
	renderCard: (issue: Issue) => ReactNode;
	/** Hands the board a way to scroll a card of this column, by its index, into view. */
	registerReveal: (key: string, reveal: ((index: number) => void) | null) => void;
}) {
	const actions = useWorkspaceActions();
	const [ref, over] = useIssueDropZone<HTMLElement>(group.key, "end");
	const listRef = useRef<HTMLDivElement>(null);
	const cardsRef = useRef<HTMLUListElement>(null);
	useDragAutoScroll(listRef);
	const label = useGroupName()(group);
	const heights = useCardHeights(cardsRef);
	const offsets = useMemo(() => {
		let measured = 0;
		let total = 0;
		for (const issue of group.issues) {
			const height = heights.get(issue.id);
			if (height !== undefined) {
				measured++;
				total += height;
			}
		}
		const estimate = measured > 0 ? total / measured : DEFAULT_CARD_HEIGHT;
		const starts = [0];
		for (const issue of group.issues) {
			starts.push((starts.at(-1) ?? 0) + (heights.get(issue.id) ?? estimate) + CARD_GAP);
		}
		return starts;
	}, [group.issues, heights]);
	const [first, last] = useItemsOnScreen(offsets, cardsRef);
	const count = group.issues.length;

	useEffect(() => {
		registerReveal(group.key, (index) => {
			const scroller = listRef.current;
			if (!scroller) return;
			const top = offsets[index] ?? 0;
			const bottom = (offsets[index + 1] ?? top) - CARD_GAP;
			if (top < scroller.scrollTop) scroller.scrollTop = top;
			else if (bottom > scroller.scrollTop + scroller.clientHeight) {
				scroller.scrollTop = bottom - scroller.clientHeight;
			}
		});
		return () => registerReveal(group.key, null);
	}, [group.key, offsets, registerReveal]);

	return (
		<section
			ref={ref}
			aria-label={label}
			className={cn(
				"flex w-72 shrink-0 flex-col rounded-lg bg-muted/50 transition-colors",
				over && "bg-accent",
			)}
		>
			<header className="flex h-10 shrink-0 items-center gap-2 pr-1.5 pl-3 text-sm">
				<GroupIcon group={group} />
				<h2 className="font-medium">{label}</h2>
				<span className="text-muted-foreground tabular-nums">{group.issues.length}</span>
				<Button
					variant="ghost"
					size="icon"
					className="ml-auto size-7"
					aria-label={
						group.by === "status" ? `Create a ${label} issue` : `Create an issue in ${label}`
					}
					onClick={() => actions.createIssue({ ...defaults, ...groupFields(group) })}
				>
					<Plus />
				</Button>
			</header>
			<div ref={listRef} className="flex min-h-16 flex-1 flex-col overflow-y-auto px-2 pb-2">
				<ul
					ref={cardsRef}
					// oxlint-disable-next-line jsx-a11y/no-redundant-roles -- explicit, as Safari drops list semantics under list-style: none
					role="list"
					style={{ gap: CARD_GAP }}
					className="flex flex-col"
				>
					{/* Each spacer stands in for cards and the gaps between them, less its own gap. */}
					<CardSpacer height={first > 0 ? (offsets[first] ?? 0) - CARD_GAP : 0} />
					{group.issues.slice(first, last).map((issue, offset) => (
						<li
							key={issue.id}
							data-card={issue.id}
							aria-posinset={first + offset + 1}
							aria-setsize={count}
							className="shrink-0"
						>
							{renderCard(issue)}
						</li>
					))}
					<CardSpacer
						height={last < count ? (offsets[count] ?? 0) - (offsets[last] ?? 0) - CARD_GAP : 0}
					/>
				</ul>
			</div>
		</section>
	);
}

/** Stands in for the cards that are not rendered, so the column keeps its height. */
function CardSpacer({ height }: { height: number }) {
	if (height <= 0) return null;
	return <li aria-hidden style={{ height }} />;
}

/**
 * The rendered height of each card in `list`, by issue id, kept as cards render, resize and scroll
 * away. A card that leaves keeps its last height, so the column does not jump when it returns.
 */
function useCardHeights(list: RefObject<HTMLUListElement | null>): ReadonlyMap<string, number> {
	const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
	const observer = useRef<ResizeObserver | null>(null);
	const observed = useRef(new Set<Element>());
	useEffect(() => () => observer.current?.disconnect(), []);
	// After every render, since scrolling renders new cards.
	useLayoutEffect(() => {
		const element = list.current;
		if (!element || typeof ResizeObserver === "undefined") return;
		observer.current ??= new ResizeObserver((entries) => {
			setHeights((current) => {
				let next: Map<string, number> | null = null;
				for (const entry of entries) {
					const target = entry.target as HTMLElement;
					const id = target.dataset.card;
					const height = target.getBoundingClientRect().height;
					// A card just removed reports nothing useful.
					if (!id || !target.isConnected || height === 0 || current.get(id) === height) continue;
					next ??= new Map(current);
					next.set(id, height);
				}
				return next ?? current;
			});
		});
		// Cards scrolled away are let go, so a long column holds only what is on screen.
		for (const card of observed.current) {
			if (card.isConnected) continue;
			observed.current.delete(card);
			observer.current.unobserve(card);
		}
		for (const card of element.querySelectorAll("li[data-card]")) {
			if (observed.current.has(card)) continue;
			observed.current.add(card);
			observer.current.observe(card);
		}
	});
	return heights;
}

interface IssueCardProps {
	issue: Issue;
	team: Team | undefined;
	assignee: Member | undefined;
	subIssues: ProjectProgress | undefined;
	blocked: boolean;
	properties: ReadonlySet<IssueProperty>;
	selected: boolean;
	/** Whether it is among the issues picked to change together. */
	checked: boolean;
	/** Whether any card is picked, so every card shows its checkbox. */
	checking: boolean;
	onCheck: (issueId: string, range: boolean) => void;
	menu: IssueField | null;
	onMenuChange: (issueId: string, menu: IssueField | null) => void;
	onSelect: (issueId: string) => void;
	registerCard: (issueId: string, link: HTMLAnchorElement | null) => void;
}

/** One issue on the board. Like a list row, its title link covers the card. */
const IssueCard = memo(function IssueCard({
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
	registerCard,
}: IssueCardProps) {
	const { slug } = useWorkspace();
	const update = useUpdateIssue();
	const issueStatus = useIssueStatus(issue);
	const key = issueKey(team, issue);
	const [cardRef, drag] = useDraggableIssue<HTMLDivElement>(issue.id);
	const menuProps = (field: IssueField) => ({
		open: menu === field,
		onOpenChange: (open: boolean) => onMenuChange(issue.id, open ? field : null),
	});

	return (
		<div
			ref={cardRef}
			data-selected={selected}
			data-checked={checked}
			className={cn(
				"group relative rounded-md border bg-card p-2 text-sm shadow-xs hover:border-foreground/20 data-[checked=true]:bg-accent data-[selected=true]:border-ring data-[selected=true]:ring-1 data-[selected=true]:ring-ring",
				drag.dragging && "opacity-40",
			)}
		>
			{drag.edge && <DropIndicator edge={drag.edge} gap={CARD_GAP} />}
			<div className="flex items-center gap-1">
				<Checkbox
					checked={checked}
					aria-label={`Select ${key}`}
					onClick={(event) => {
						// Toggled here, with the Shift key in hand, rather than by Radix.
						event.preventDefault();
						onCheck(issue.id, event.shiftKey);
					}}
					className={cn(
						"relative z-10 mx-0.5 border-muted-foreground/60",
						!checking &&
							!checked &&
							"opacity-0 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100",
					)}
				/>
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
				{properties.has("id") && (
					<span aria-hidden className="font-mono text-xs text-muted-foreground tabular-nums">
						{key}
					</span>
				)}
				{properties.has("assignee") && (
					<div className="ml-auto">
						<AssigneePicker
							value={issue.assigneeId}
							onChange={(assigneeId) => update(issue, { assigneeId })}
							{...menuProps("assignee")}
						>
							<RowButton label={assignee ? `Assignee: ${assignee.name}` : "Assign"}>
								<MemberAvatar member={assignee} />
							</RowButton>
						</AssigneePicker>
					</div>
				)}
			</div>
			<Link
				ref={(link) => registerCard(issue.id, link)}
				to="/$workspace/issue/$issueKey"
				params={{ workspace: slug, issueKey: key }}
				onFocus={() => onSelect(issue.id)}
				draggable={false}
				className="line-clamp-2 px-1.5 outline-none after:absolute after:inset-0"
			>
				<span className="sr-only">{key} </span>
				{issue.title}
			</Link>
			<div className="mt-1.5 flex min-w-0 items-center gap-1">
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
				{properties.has("labels") && <LabelChips labelIds={issue.labelIds} max={3} />}
				<div className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
					<BlockedMark blocked={blocked} />
					{properties.has("subIssues") && <SubIssueCount progress={subIssues} />}
					{properties.has("dueDate") && <DueDate issue={issue} />}
					{properties.has("estimate") && <Estimate estimate={issue.estimate} />}
				</div>
			</div>
		</div>
	);
});
