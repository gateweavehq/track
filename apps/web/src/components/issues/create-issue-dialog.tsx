import {
	type IssuePriority,
	type IssueStatus,
	type IssueTemplate,
	MAX_LABELS_PER_ISSUE,
} from "@gateweave/track-protocol";
import { uuidv7 } from "@gateweave/track-sync-client";
import { useSyncClient } from "@gateweave/track-sync-client/react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, FileText, Layers, Tag } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { CycleIcon } from "#/components/cycles/meta";
import { MemberAvatar } from "#/components/members/member-avatar";
import { keepOpenForMentions, useMentions } from "#/components/mention-menu";
import { ProjectStatusIcon } from "#/components/projects/meta";
import { Button } from "#/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "#/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Kbd } from "#/components/ui/kbd";
import { type IssueDefaults, useWorkspace } from "#/components/workspace/context";
import { cycleName } from "#/lib/cycles";
import { MOD_LABEL } from "#/lib/hotkeys";
import { issueKey, sortOrderAfter } from "#/lib/issues";
import { send } from "#/lib/mutations";
import {
	useCyclesById,
	useMembersById,
	useProjectsById,
	useTeamStatuses,
	useTeams,
	useTeamTemplates,
} from "#/lib/queries";
import { applyTemplate, type IssueDraft } from "#/lib/templates";
import { LabelChips, LabelMenu } from "./labels";
import { PRIORITY_META, PriorityIcon, StatusIcon } from "./meta";
import {
	AssigneePicker,
	CyclePicker,
	PriorityPicker,
	ProjectPicker,
	StatusPicker,
	TeamPicker,
} from "./pickers";

export function CreateIssueDialog({
	defaults,
	onClose,
}: {
	defaults: IssueDefaults;
	onClose: () => void;
}) {
	const client = useSyncClient();
	const navigate = useNavigate();
	const { slug } = useWorkspace();
	const teams = useTeams();
	const members = useMembersById();
	const projects = useProjectsById();
	const cycles = useCyclesById();
	// What the issue starts as: the defaults, then the template asked for, if there is one.
	const [initial] = useState(() => {
		const state = client.getState();
		const draft: IssueDraft = {
			title: "",
			description: "",
			priority: defaults.priority ?? 0,
			assigneeId: defaults.assigneeId ?? null,
			// Defaults can come from a URL, so they may name labels that do not exist.
			labelIds: [...new Set(defaults.labelIds)].filter((id) => state.labels.has(id)),
		};
		const template = defaults.templateId ? state.templates.get(defaults.templateId) : undefined;
		if (!template) return { draft, template: null, teamId: defaults.teamId };
		const filled = applyTemplate(draft, template, state.labels, state.members);
		return { draft: filled, template: template.name, teamId: template.teamId };
	});
	const [teamId, setTeamId] = useState(initial.teamId ?? teams[0]?.id ?? "");
	const [title, setTitle] = useState(initial.draft.title);
	const [description, setDescription] = useState(initial.draft.description);
	const [statusKey, setStatusKey] = useState<IssueStatus | null>(defaults.status ?? null);
	const [priority, setPriority] = useState<IssuePriority>(initial.draft.priority);
	const [assigneeId, setAssigneeId] = useState<string | null>(initial.draft.assigneeId);
	/** The name of the template last applied, for its button to show. */
	const [templateName, setTemplateName] = useState<string | null>(initial.template);
	// The default comes from the page on screen, whose project may be deleted by now.
	const [projectId, setProjectId] = useState<string | null>(
		defaults.projectId && client.getState().projects.has(defaults.projectId)
			? defaults.projectId
			: null,
	);
	const project = projectId ? projects.get(projectId) : undefined;
	const [cycleId, setCycleId] = useState<string | null>(defaults.cycleId ?? null);
	const [labelIds, setLabelIds] = useState(initial.draft.labelIds);
	const team = teams.find((t) => t.id === teamId) ?? teams[0];
	const templates = useTeamTemplates(team?.id);

	function chooseTemplate(template: IssueTemplate) {
		const state = client.getState();
		const current = { title, description, priority, assigneeId, labelIds };
		const next = applyTemplate(current, template, state.labels, state.members);
		setTitle(next.title);
		setDescription(next.description);
		setPriority(next.priority);
		setAssigneeId(next.assigneeId);
		setLabelIds(next.labelIds);
		setTemplateName(template.name);
	}
	// A cycle belongs to one team, so picking another team leaves it behind. One that has
	// completed takes no more issues.
	const cycle = cycleId ? cycles.get(cycleId) : undefined;
	const plannedCycle =
		cycle && cycle.teamId === team?.id && cycle.completedAt === null ? cycle : undefined;
	// Each team has its own statuses: the one picked if the team has it, else the team's first.
	const teamStatuses = useTeamStatuses(team?.id);
	const status = teamStatuses.find((option) => option.key === statusKey) ?? teamStatuses[0];
	const intake = defaults.intake === true;
	const noun = intake ? "request" : "issue";

	function submit() {
		if (!team || !title.trim()) return;
		const id = uuidv7();
		const sent = send(client, {
			name: "issue.create",
			args: {
				id,
				teamId: team.id,
				title,
				description: description.trim() ? description : null,
				status: status?.key,
				priority,
				assigneeId,
				// A project picked here may have been deleted elsewhere since.
				projectId: projectId && client.getState().projects.has(projectId) ? projectId : null,
				// The cycle may have completed since it was picked, and an issue cannot join it then.
				cycleId:
					plannedCycle && client.getState().cycles.get(plannedCycle.id)?.completedAt === null
						? plannedCycle.id
						: null,
				// A label picked here may have been deleted elsewhere since.
				labelIds: labelIds.filter((id) => client.getState().labels.has(id)),
				sortOrder: sortOrderAfter(client.getState().activeIssues.values()),
				...(intake && { intake: true }),
			},
		});
		if (!sent) return;
		onClose();
		const created = client.getState().issues.get(id);
		const made = intake ? "Filed" : "Created";
		toast.success(created ? `${made} ${issueKey(team, created)}` : `${made} the ${noun}`, {
			description: title.trim(),
			action: {
				label: "Open",
				// The server may renumber the issue, so look its key up when the user asks.
				onClick: () => {
					const state = client.getState();
					const issue = state.issues.get(id);
					if (!issue) return;
					void navigate({
						to: "/$workspace/issue/$issueKey",
						params: { workspace: slug, issueKey: issueKey(state.teams.get(issue.teamId), issue) },
					});
				},
			},
		});
	}

	const textarea = useRef<HTMLTextAreaElement>(null);
	const mentions = useMentions(textarea, setDescription);

	function onSubmit(event: FormEvent) {
		event.preventDefault();
		submit();
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			submit();
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				className="top-[20%] max-h-[calc(80dvh-1rem)] max-w-2xl translate-y-0 gap-0 p-0"
				onEscapeKeyDown={keepOpenForMentions}
			>
				<form onSubmit={onSubmit} onKeyDown={onKeyDown}>
					<div className="flex items-center gap-1.5 px-4 pt-4 text-sm">
						<TeamPicker teams={teams} value={team?.id ?? ""} onChange={setTeamId}>
							<Button type="button" variant="outline" size="sm" className="h-7 px-2 font-mono">
								{team?.key ?? "Team"}
							</Button>
						</TeamPicker>
						<ChevronRight className="size-4 text-muted-foreground" />
						<DialogTitle className="text-sm font-normal">
							{intake ? `New request for ${team?.name ?? "the team"}'s intake` : "New issue"}
						</DialogTitle>
						<DialogDescription className="sr-only">
							Give the {noun} a title, then press Enter to create it.
						</DialogDescription>
						{templates.length > 0 && (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										className="mr-7 ml-auto h-7 max-w-48 px-2 text-muted-foreground"
									>
										<FileText />
										<span className="truncate">{templateName ?? "Template"}</span>
										<ChevronDown className="size-3.5" />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" className="max-w-72">
									<DropdownMenuLabel>{team?.name} templates</DropdownMenuLabel>
									{templates.map((template) => (
										<DropdownMenuItem key={template.id} onSelect={() => chooseTemplate(template)}>
											<span className="truncate">{template.name}</span>
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</div>
					<div className="space-y-2 px-4 py-3">
						<input
							value={title}
							onChange={(event) => setTitle(event.target.value)}
							placeholder={intake ? "Request title" : "Issue title"}
							aria-label="Title"
							maxLength={512}
							// oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by the user to type a title at once
							autoFocus
							className="w-full bg-transparent text-lg font-medium outline-none placeholder:text-muted-foreground"
						/>
						<div className="relative">
							<textarea
								ref={textarea}
								value={description}
								onChange={(event) => {
									setDescription(event.target.value);
									mentions.update(event.currentTarget);
								}}
								onSelect={(event) => mentions.update(event.currentTarget)}
								onBlur={mentions.close}
								onKeyDown={mentions.onKeyDown}
								{...mentions.aria}
								placeholder="Add a description…"
								aria-label="Description"
								rows={4}
								className="field-sizing-content max-h-80 min-h-24 w-full resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground"
							/>
							{mentions.menu}
						</div>
					</div>
					<div className="flex flex-wrap gap-2 px-4 pb-3">
						<StatusPicker teamId={team?.id ?? ""} value={status?.key ?? ""} onChange={setStatusKey}>
							<Button type="button" variant="outline" size="sm" className="h-7 px-2">
								{status && <StatusIcon status={status} />}
								{status?.name ?? "Status"}
							</Button>
						</StatusPicker>
						<PriorityPicker value={priority} onChange={setPriority}>
							<Button type="button" variant="outline" size="sm" className="h-7 px-2">
								<PriorityIcon priority={priority} />
								{priority === 0 ? "Priority" : PRIORITY_META[priority].label}
							</Button>
						</PriorityPicker>
						<AssigneePicker value={assigneeId} onChange={setAssigneeId}>
							<Button type="button" variant="outline" size="sm" className="h-7 px-2">
								<MemberAvatar
									member={assigneeId ? members.get(assigneeId) : undefined}
									className="size-4"
								/>
								{assigneeId ? (members.get(assigneeId)?.name ?? "Unknown") : "Assignee"}
							</Button>
						</AssigneePicker>
						<ProjectPicker value={project?.id ?? null} onChange={setProjectId}>
							<Button type="button" variant="outline" size="sm" className="h-7 max-w-48 px-2">
								{project ? (
									<>
										<ProjectStatusIcon status={project.status} />
										<span className="truncate">{project.name}</span>
									</>
								) : (
									<>
										<Layers />
										Project
									</>
								)}
							</Button>
						</ProjectPicker>
						{team?.cycles && (
							<CyclePicker teamId={team.id} value={plannedCycle?.id ?? null} onChange={setCycleId}>
								<Button type="button" variant="outline" size="sm" className="h-7 max-w-48 px-2">
									<CycleIcon className="text-current" />
									<span className="truncate">
										{plannedCycle ? cycleName(plannedCycle) : "Cycle"}
									</span>
								</Button>
							</CyclePicker>
						)}
						<LabelMenu
							selected={labelIds}
							creatable
							onToggle={(id) =>
								setLabelIds((ids) =>
									ids.includes(id)
										? ids.filter((other) => other !== id)
										: ids.length < MAX_LABELS_PER_ISSUE
											? [...ids, id]
											: ids,
								)
							}
						>
							<Button type="button" variant="outline" size="sm" className="h-7 max-w-full px-2">
								{labelIds.length > 0 ? (
									<LabelChips labelIds={labelIds} max={3} />
								) : (
									<>
										<Tag />
										Labels
									</>
								)}
							</Button>
						</LabelMenu>
					</div>
					<div className="flex items-center justify-end gap-3 border-t px-4 py-3">
						<span className="hidden items-center gap-1 text-xs text-muted-foreground sm:flex">
							<Kbd>{MOD_LABEL}</Kbd>
							<Kbd>Enter</Kbd>
						</span>
						<Button type="submit" size="sm" disabled={!team || !title.trim()}>
							{intake ? "File request" : "Create issue"}
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}
