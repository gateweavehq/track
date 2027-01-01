import {
	type IssuePriority,
	type IssueStatus,
	PROJECT_STATUSES,
	type ProjectStatus,
	type Team,
} from "@gateweave/track-protocol";
import { Check, Gauge, Layers } from "lucide-react";
import { type ReactNode, useState } from "react";
import { CycleIcon, cycleDates } from "#/components/cycles/meta";
import { MemberAvatar } from "#/components/members/member-avatar";
import { PROJECT_STATUS_META, ProjectStatusIcon } from "#/components/projects/meta";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "#/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "#/components/ui/popover";
import { useWorkspace } from "#/components/workspace/context";
import { labelKeywordsFilter } from "#/lib/command-filter";
import { cycleName, stateOf } from "#/lib/cycles";
import { ESTIMATE_OPTIONS, estimateLabel } from "#/lib/issues";
import {
	useActiveMembers,
	useProjectList,
	useTeamCycles,
	useTeamStatuses,
	useTeamsById,
} from "#/lib/queries";
import { cn } from "#/lib/utils";
import { PRIORITY_META, PRIORITY_ORDER, PriorityIcon, StatusIcon } from "./meta";

interface Option<V> {
	value: V;
	label: string;
	icon: ReactNode;
	/** A quiet note after the label, such as a date. */
	detail?: string;
	keywords?: string[];
}

interface PickerProps<V> {
	value: V;
	onChange: (value: V) => void;
	/** The trigger. Must be a single element that accepts a ref, such as a button. */
	children: ReactNode;
	/** Pass both to control the popover, for example to open it from a keyboard shortcut. */
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	/**
	 * For several issues whose values differ: nothing is checked, and every choice is sent, even
	 * the value given, which is only where the menu starts.
	 */
	mixed?: boolean;
}

function OptionPicker<V extends string | number | null>({
	options,
	placeholder,
	value,
	onChange,
	children,
	open: controlledOpen,
	onOpenChange,
	mixed = false,
}: PickerProps<V> & { options: Option<V>[]; placeholder: string }) {
	const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
	const open = controlledOpen ?? uncontrolledOpen;
	const setOpen = onOpenChange ?? setUncontrolledOpen;

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>{children}</PopoverTrigger>
			<PopoverContent className="w-60 p-0">
				{/* Start on the current value, so Enter keeps it and the arrows move from it. */}
				<Command defaultValue={String(value)} loop vimBindings={false} filter={labelKeywordsFilter}>
					<CommandInput placeholder={placeholder} />
					<CommandList>
						<CommandEmpty>No matches</CommandEmpty>
						<CommandGroup>
							{options.map((option) => (
								<CommandItem
									key={String(option.value)}
									value={String(option.value)}
									keywords={[option.label, ...(option.keywords ?? [])]}
									onSelect={() => {
										setOpen(false);
										if (mixed || option.value !== value) onChange(option.value);
									}}
								>
									{option.icon}
									<span className="truncate">{option.label}</span>
									{option.detail && (
										<span className="ml-auto shrink-0 text-xs text-muted-foreground">
											{option.detail}
										</span>
									)}
									{!mixed && option.value === value && (
										<>
											<Check className={cn("size-4 shrink-0", !option.detail && "ml-auto")} />
											{/* The check is drawn only; a screen reader hears which value is the current one. */}
											<span className="sr-only">, current</span>
										</>
									)}
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}

/** One of a team's statuses, in the team's order. */
export function StatusPicker({ teamId, ...props }: PickerProps<IssueStatus> & { teamId: string }) {
	const options = useTeamStatuses(teamId).map((status) => ({
		value: status.key,
		label: status.name,
		icon: <StatusIcon status={status} />,
	}));
	return <OptionPicker {...props} options={options} placeholder="Change status…" />;
}

const PRIORITY_OPTIONS: Option<IssuePriority>[] = PRIORITY_ORDER.map((priority) => ({
	value: priority,
	label: PRIORITY_META[priority].label,
	icon: <PriorityIcon priority={priority} />,
}));

export function PriorityPicker(props: PickerProps<IssuePriority>) {
	return <OptionPicker {...props} options={PRIORITY_OPTIONS} placeholder="Set priority…" />;
}

export function AssigneePicker(props: PickerProps<string | null>) {
	const { userId } = useWorkspace();
	const members = useActiveMembers();
	// You first, then everyone else alphabetically, so assigning yourself is one keystroke.
	const sorted = [...members].sort((a, b) => Number(b.id === userId) - Number(a.id === userId));
	const options: Option<string | null>[] = [
		{ value: null, label: "No assignee", icon: <MemberAvatar member={undefined} /> },
		...sorted.map((member) => ({
			value: member.id,
			label: member.id === userId ? `${member.name} (you)` : member.name,
			icon: <MemberAvatar member={member} />,
			keywords: [member.email, ...(member.id === userId ? ["me"] : [])],
		})),
	];
	return <OptionPicker {...props} options={options} placeholder="Assign to…" />;
}

/** A project for an issue, or none. A project deleted elsewhere is no longer offered. */
export function ProjectPicker(props: PickerProps<string | null>) {
	const projects = useProjectList();
	const options: Option<string | null>[] = [
		{ value: null, label: "No project", icon: <Layers className="size-4 text-muted-foreground" /> },
		...projects.map((project) => ({
			value: project.id,
			label: project.name,
			icon: <ProjectStatusIcon status={project.status} />,
		})),
	];
	return <OptionPicker {...props} options={options} placeholder="Set project…" />;
}

/**
 * A cycle of the issue's team that has not completed, or none. The issue's own cycle is listed even
 * when it has completed, so the picker still shows where the issue was planned.
 */
export function CyclePicker({ teamId, ...props }: PickerProps<string | null> & { teamId: string }) {
	const teams = useTeamsById();
	const cycles = useTeamCycles(teamId);
	const now = Date.now();
	const options: Option<string | null>[] = [
		{ value: null, label: "No cycle", icon: <CycleIcon /> },
		...cycles.flatMap((cycle) => {
			const state = stateOf(cycle, teams, now);
			if (state === "completed" && cycle.id !== props.value) return [];
			return [
				{
					value: cycle.id,
					label: cycleName(cycle),
					detail: state === "current" ? "Current" : cycleDates(cycle),
					icon: <CycleIcon state={state} />,
					keywords: [`Cycle ${cycle.number}`, state],
				},
			];
		}),
	];
	return <OptionPicker {...props} options={options} placeholder="Set cycle…" />;
}

/** Points on a short scale, or none. An estimate set off the scale, by an agent, is listed too. */
export function EstimatePicker(props: PickerProps<number | null>) {
	const scale: number[] = [...ESTIMATE_OPTIONS];
	if (props.value !== null && !scale.includes(props.value)) {
		scale.push(props.value);
		scale.sort((a, b) => a - b);
	}
	const options: Option<number | null>[] = [
		{ value: null, label: "No estimate", icon: <Gauge className="size-4 text-muted-foreground" /> },
		...scale.map((points) => ({
			value: points,
			label: estimateLabel(points),
			icon: <Gauge className="size-4" />,
		})),
	];
	return <OptionPicker {...props} options={options} placeholder="Set estimate…" />;
}

export function ProjectStatusPicker(props: PickerProps<ProjectStatus>) {
	return <OptionPicker {...props} options={PROJECT_STATUS_OPTIONS} placeholder="Change status…" />;
}

const PROJECT_STATUS_OPTIONS: Option<ProjectStatus>[] = PROJECT_STATUSES.map((status) => ({
	value: status,
	label: PROJECT_STATUS_META[status].label,
	icon: <ProjectStatusIcon status={status} />,
}));

/** A project's lead: a person, since agents propose and work but do not lead. */
export function LeadPicker(props: PickerProps<string | null>) {
	const { userId } = useWorkspace();
	const people = useActiveMembers().filter((member) => member.role !== "agent");
	const sorted = [...people].sort((a, b) => Number(b.id === userId) - Number(a.id === userId));
	const options: Option<string | null>[] = [
		{ value: null, label: "No lead", icon: <MemberAvatar member={undefined} /> },
		...sorted.map((member) => ({
			value: member.id,
			label: member.id === userId ? `${member.name} (you)` : member.name,
			icon: <MemberAvatar member={member} />,
			keywords: [member.email, ...(member.id === userId ? ["me"] : [])],
		})),
	];
	return <OptionPicker {...props} options={options} placeholder="Choose a lead…" />;
}

export function TeamPicker({ teams, ...props }: PickerProps<string> & { teams: Team[] }) {
	const options: Option<string>[] = teams.map((team) => ({
		value: team.id,
		label: team.name,
		icon: <span className="w-8 shrink-0 font-mono text-xs text-muted-foreground">{team.key}</span>,
		keywords: [team.key],
	}));
	return <OptionPicker {...props} options={options} placeholder="Choose a team…" />;
}
