import type { Issue, IssueDisplay, IssueFilterKey, IssueFilters } from "@gateweave/track-protocol";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
	CalendarDays,
	ChartGantt,
	Columns3,
	type LucideIcon,
	Plus,
	Rows3,
	Search,
	Table2,
} from "lucide-react";
import {
	type ReactNode,
	type RefObject,
	useDeferredValue,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { type IssueDefaults, useWorkspaceActions } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { relativeCycles } from "#/lib/cycles";
import type { DisplayUpdate } from "#/lib/display";
import {
	activeFilters,
	defaultsFromFilters,
	type FiltersUpdate,
	hasFilters,
	lostFilters,
	matchesFilters,
} from "#/lib/filters";
import { MOD_LABEL, useHotkeys } from "#/lib/hotkeys";
import { issueKey, matchesQuery } from "#/lib/issues";
import {
	useCyclesById,
	useLabelsById,
	useMembersById,
	useProjectsById,
	useStatuses,
	useTeamsById,
} from "#/lib/queries";
import { cn } from "#/lib/utils";
import type { IssueView } from "#/lib/views";
import { DisplayMenu } from "./display-menu";
import { useDragAutoScroll } from "./dnd";
import { ActiveFilters, FilterMenu } from "./filter-menu";
import { IssueBoard } from "./issue-board";
import { IssueCalendar } from "./issue-calendar";
import { IssueList } from "./issue-list";
import { IssueTable } from "./issue-table";
import { IssueTimeline } from "./issue-timeline";

/**
 * A page of issues: a header with a text filter, the filter menu, the view switch and a create
 * button, a row of the filters in force, then the issues in the chosen layout. The page is its
 * own scroll container.
 */
export function IssuesPage({
	title,
	badge,
	issues,
	defaults,
	empty,
	view,
	onViewChange,
	filters,
	onFiltersChange,
	display,
	onDisplayChange,
	offeredFilters,
	filterActions,
	headerActions,
	intro,
	scope,
}: {
	title: string;
	badge?: ReactNode;
	/** Shown between the header and the issues, such as a project's details. */
	intro?: ReactNode;
	/** What the page remembers its view by (the scope `useIssueView` takes), and remounts on. */
	scope: string;
	issues: Issue[];
	defaults: IssueDefaults;
	empty: ReactNode;
	view: IssueView;
	onViewChange: (view: IssueView) => void;
	/** Which issues to show. Values that no longer resolve, such as a deleted label, are ignored. */
	filters: IssueFilters;
	onFiltersChange: (update: FiltersUpdate) => void;
	/** How to group, order and show the issues. */
	display: IssueDisplay;
	onDisplayChange: (update: DisplayUpdate) => void;
	/** The filters this page offers; what the page is about, such as its team, is not one. */
	offeredFilters: readonly IssueFilterKey[];
	/** Shown at the end of the row of filters in force, such as a way to save them. */
	filterActions?: ReactNode;
	/** Shown in the header before the filter menu, such as a link to the team's archive. */
	headerActions?: ReactNode;
}) {
	const actions = useWorkspaceActions();
	const teams = useTeamsById();
	const members = useMembersById();
	const labels = useLabelsById();
	const projects = useProjectsById();
	const cycles = useCyclesById();
	const statuses = useStatuses();
	// The words live in the address (`q`): Back and a shared link keep them.
	const urlSearch = useSearch({ strict: false }) as { q?: string };
	const navigate = useNavigate();
	const urlQuery = typeof urlSearch.q === "string" ? urlSearch.q : "";
	const [query, setQueryState] = useState(urlQuery);
	const setQuery = (next: string) => {
		setQueryState(next);
		void navigate({
			to: ".",
			replace: true,
			search: (previous: Record<string, unknown>) => ({ ...previous, q: next || undefined }),
		});
	};
	// The address can change under the box: Back, Forward, a pasted link.
	useEffect(() => {
		if (urlQuery !== query) setQueryState(urlQuery);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [urlQuery]);
	const deferredQuery = useDeferredValue(query);
	const filterRef = useRef<HTMLInputElement>(null);
	const pageRef = useRef<HTMLDivElement>(null);
	const toolbarRef = useRef<HTMLDivElement>(null);
	const toolbarHeight = useHeight(toolbarRef);
	// A board scrolls inside its columns; a list or a calendar scrolls the page, and so does a
	// board below an intro.
	useDragAutoScroll(pageRef, view !== "board" || Boolean(intro));

	useHotkeys({
		"/": () => filterRef.current?.focus(),
		// Toggles list and board only; from any other view it goes to the list.
		"mod+b": () => onViewChange(view === "list" ? "board" : "list"),
	});

	// A shared link or a saved view can name labels, people or projects that have gone since.
	const active = useMemo(
		() => activeFilters(filters, { teams, members, projects, cycles, labels }),
		[filters, teams, members, projects, cycles, labels],
	);
	const filtering = hasFilters(active);
	// New issues pass the filters, so they show up here; what the page itself says comes first.
	const issueDefaults = useMemo(
		() => ({ ...defaultsFromFilters(active), ...defaults }),
		[active, defaults],
	);
	const { setPageDefaults } = actions;
	useEffect(() => {
		setPageDefaults(issueDefaults);
		return () => setPageDefaults(null);
	}, [setPageDefaults, issueDefaults]);

	const filtered = useMemo(() => {
		const text = deferredQuery.trim();
		if (!text && !filtering) return issues;
		const now = new Date();
		const relative = relativeCycles(cycles.values(), teams, now.getTime());
		return issues.filter(
			(issue) =>
				matchesFilters(issue, active, now, relative, statuses, teams) &&
				(!text ||
					matchesQuery(
						text,
						issueKey(teams.get(issue.teamId), issue),
						issue.title,
						issue.description ?? "",
						(issue.assigneeId && members.get(issue.assigneeId)?.name) || "",
						issue.labelIds.map((id) => labels.get(id)?.name ?? "").join(" "),
					)),
		);
	}, [issues, deferredQuery, active, filtering, teams, members, labels, cycles, statuses]);

	const text = query.trim();
	const emptyState =
		text || filtering ? (
			<Notice
				title="No matching issues"
				action={
					<Button
						variant="outline"
						onClick={() => {
							setQuery("");
							onFiltersChange(() => ({}));
						}}
					>
						Clear filters
					</Button>
				}
			>
				{text
					? `Nothing here matches “${text}” with these filters.`
					: "Nothing here matches these filters."}
			</Notice>
		) : (
			empty
		);

	return (
		<div ref={pageRef} className="flex h-full flex-col overflow-y-auto">
			<div ref={toolbarRef} className="sticky top-0 z-30 shrink-0 bg-background">
				{/* On a narrow screen the controls take a row of their own when they do not fit beside
				    the title, which would otherwise shrink to nothing. */}
				<header className="flex min-h-12 flex-wrap items-center gap-2 border-b px-3 py-1.5 sm:px-4 xl:flex-nowrap">
					<div className="flex min-w-0 items-center gap-2">
						<h1 className="truncate text-sm font-medium">{title}</h1>
						{badge}
						<span
							className="text-sm text-muted-foreground tabular-nums"
							title={
								text || filtering ? `${filtered.length} of ${issues.length} issues` : undefined
							}
						>
							{text || filtering ? `${filtered.length}/${issues.length}` : issues.length}
						</span>
						{/* Always there, so a screen reader hears the count change as the filter does. */}
						<span role="status" className="sr-only">
							{text || filtering ? `${filtered.length} of ${issues.length} issues` : ""}
						</span>
					</div>
					<div className="ml-auto flex items-center gap-1.5 sm:gap-2">
						<div className="relative">
							<Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
							<input
								ref={filterRef}
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Escape") {
										setQuery("");
										event.currentTarget.blur();
									}
								}}
								placeholder="Filter issues"
								aria-label="Filter issues"
								className="h-8 w-14 rounded-md border bg-transparent pr-2 pl-8 text-base outline-none md:text-sm placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring sm:w-32 lg:w-56"
							/>
						</div>
						{headerActions}
						<FilterMenu filters={active} onChange={onFiltersChange} offered={offeredFilters} />
						{(view === "list" || view === "board") && (
							<DisplayMenu display={display} onChange={onDisplayChange} layout={view} />
						)}
						<ViewSwitch view={view} onChange={onViewChange} />
						<Button
							size="sm"
							aria-label="New issue"
							onClick={() => actions.createIssue(issueDefaults)}
						>
							<Plus />
							<span className="hidden sm:inline">New issue</span>
						</Button>
					</div>
				</header>
				{lostFilters(filters, active) && (
					<p role="status" className="border-b px-4 py-1.5 text-xs text-muted-foreground">
						A filter here names something that no longer exists, so it is left out.
					</p>
				)}
				{(filtering || filterActions) && (
					<ActiveFilters filters={active} onChange={onFiltersChange}>
						{filterActions}
					</ActiveFilters>
				)}
			</div>
			{intro}
			{view === "board" ? (
				// Below an intro, the board is as high as the space under the toolbar instead of what the
				// intro leaves, so the intro scrolls away and the columns get the whole page.
				<div
					className={intro && filtered.length > 0 ? "shrink-0" : "min-h-0 flex-1"}
					style={
						intro && filtered.length > 0 ? { height: `calc(100% - ${toolbarHeight}px)` } : undefined
					}
				>
					<IssueBoard
						issues={filtered}
						display={display}
						defaults={issueDefaults}
						empty={emptyState}
					/>
				</div>
			) : view === "calendar" ? (
				<IssueCalendar issues={filtered} empty={emptyState} />
			) : view === "table" ? (
				<IssueTable
					key={scope}
					issues={filtered}
					empty={emptyState}
					display={display}
					onDisplayChange={onDisplayChange}
				/>
			) : view === "timeline" ? (
				<IssueTimeline issues={filtered} empty={emptyState} />
			) : (
				<IssueList
					issues={filtered}
					display={display}
					defaults={issueDefaults}
					empty={emptyState}
				/>
			)}
		</div>
	);
}

/** An element's height in pixels, kept up to date as its content wraps or changes. */
function useHeight(ref: RefObject<HTMLElement | null>): number {
	const [height, setHeight] = useState(0);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		const measure = () => setHeight(element.offsetHeight);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref]);
	return height;
}

const VIEW_OPTIONS: { view: IssueView; label: string; icon: LucideIcon }[] = [
	{ view: "list", label: "List", icon: Rows3 },
	{ view: "board", label: "Board", icon: Columns3 },
	{ view: "calendar", label: "Calendar", icon: CalendarDays },
	{ view: "table", label: "Table", icon: Table2 },
	{ view: "timeline", label: "Timeline", icon: ChartGantt },
];

/**
 * The layouts side by side, or on a phone, where five buttons crowd the header off the screen, one
 * button showing the current layout that opens a menu of them.
 */
function ViewSwitch({ view, onChange }: { view: IssueView; onChange: (view: IssueView) => void }) {
	const current = VIEW_OPTIONS.find((option) => option.view === view) ?? VIEW_OPTIONS[0];
	return (
		<>
			<fieldset className="hidden rounded-md border p-0.5 sm:flex">
				<legend className="sr-only">View</legend>
				{VIEW_OPTIONS.map((option) => (
					<button
						key={option.view}
						type="button"
						aria-pressed={view === option.view}
						aria-label={option.label}
						title={`${option.label} (${MOD_LABEL} B to switch)`}
						onClick={() => onChange(option.view)}
						className={cn(
							"flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
							view === option.view && "bg-accent text-foreground",
						)}
					>
						<option.icon className="size-3.5" />
					</button>
				))}
			</fieldset>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="outline"
						size="icon"
						className="size-8 sm:hidden"
						aria-label={`View: ${current?.label}`}
					>
						{current && <current.icon className="size-3.5" />}
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuRadioGroup
						value={view}
						onValueChange={(value) => {
							const option = VIEW_OPTIONS.find((candidate) => candidate.view === value);
							if (option) onChange(option.view);
						}}
					>
						{VIEW_OPTIONS.map((option) => (
							<DropdownMenuRadioItem key={option.view} value={option.view} className="gap-2">
								<option.icon className="size-4 text-muted-foreground" />
								{option.label}
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		</>
	);
}
