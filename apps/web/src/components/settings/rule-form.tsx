import {
	MAX_RULE_ACTIONS,
	MAX_RULE_CONDITIONS,
	MEMBER_ROLES,
	RULE_TRIGGER_FIELDS,
	type Rule,
	type RuleAction,
	type RuleCondition,
	type RuleTrigger,
} from "@gateweave/track-protocol";
import { mutationSchema } from "@gateweave/track-protocol/valibot";
import { uuidv7 } from "@gateweave/track-sync-client";
import { useSyncClient } from "@gateweave/track-sync-client/react";
import { Plus, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import * as v from "valibot";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Textarea } from "#/components/ui/textarea";
import { cycleName } from "#/lib/cycles";
import { send } from "#/lib/mutations";
import {
	useActiveMembers,
	useCyclesById,
	useLabels,
	useStatuses,
	useTeams,
	useTemplates,
} from "#/lib/queries";
import { type Recipe, TEXT } from "#/lib/rules";
import { RulePreviewPanel } from "./rule-preview-panel";
import { selectClass } from "./source-form";

/**
 * Keys for the editor's rows. Rows are edited in place and their array is only ever changed
 * through these helpers, so a row's key follows it for as long as it exists.
 */
function useRowKeys(count: number): [string[], (update: (keys: string[]) => string[]) => void] {
	const [keys, setKeys] = useState<string[]>(() =>
		Array.from({ length: count }, () => crypto.randomUUID()),
	);
	return [keys, setKeys];
}

const TEXT_FORM = {
	triggerKinds: {
		"issue.created": "An issue is created",
		"issue.updated": "An issue changes",
		"comment.created": "Someone comments",
	} as Record<RuleTrigger["kind"], string>,
	conditionKinds: {
		status: "Its status is",
		priority: "Its priority is",
		assignee: "Its assignee is",
		team: "Its team is",
		label: "It has the label",
		text: "Its text contains",
		actor: "Whoever did it is",
		actorRole: "Whoever did it has the role",
	} as Record<RuleCondition["kind"], string>,
	actionKinds: {
		setStatus: "Set its status",
		setPriority: "Set its priority",
		assign: "Assign it",
		addLabel: "Add a label",
		removeLabel: "Remove a label",
		comment: "Comment",
		moveToCycle: "Move it to a cycle",
		createLinkedIssue: "Create a linked issue",
	} as Record<RuleAction["kind"], string>,
	priorities: [
		{ value: 1, name: "Urgent" },
		{ value: 2, name: "High" },
		{ value: 3, name: "Medium" },
		{ value: 4, name: "Low" },
	] as const,
};

export type RuleDraft = {
	name: string;
	enabled: boolean;
	trigger: RuleTrigger;
	conditions: RuleCondition[];
	actions: RuleAction[];
};

function draftOf(rule: Rule | undefined, recipe: Recipe | undefined): RuleDraft {
	const source = rule ?? recipe?.rule;
	return {
		name: source?.name ?? "",
		enabled: rule?.enabled ?? true,
		trigger: source?.trigger ?? { kind: "issue.created" },
		conditions: source?.conditions ? [...source.conditions] : [],
		actions: source?.actions ? [...source.actions] : [],
	};
}

/** Creates a rule, or edits one, in the shape the mutation schemas expect. */
export function RuleDialog({
	rule,
	recipe,
	onClose,
}: {
	rule: Rule | undefined;
	recipe: Recipe | undefined;
	onClose: () => void;
}) {
	const client = useSyncClient();
	const [draft, setDraft] = useState<RuleDraft>(() => draftOf(rule, recipe));
	const [error, setError] = useState<string | null>(null);
	const statusKeys = useStatusKeys();
	const members = useActiveMembers();
	const labels = useLabels();
	const templates = useTemplates();
	const cycles = useCyclesById();
	const memberIds = new Set(members.map(({ id }) => id));
	const labelIds = new Set(labels.map(({ id }) => id));
	const templateIds = new Set(templates.map(({ id }) => id));
	const patch = (part: Partial<RuleDraft>) => {
		setError(null);
		setDraft((now) => ({ ...now, ...part }));
	};

	/** The first row still holding its placeholder, as a sentence the user can act on. */
	const incomplete = (): string | null => {
		for (const condition of draft.conditions) {
			if (condition.kind === "status" && !statusKeys.some(({ key }) => key === condition.is))
				return "Choose a status for the condition.";
			if ((condition.kind === "team" || condition.kind === "actor") && !condition.is)
				return "A condition still asks you to pick.";
			if (condition.kind === "actor" && !memberIds.has(condition.is))
				return "Choose a member for the condition.";
			if (condition.kind === "assignee" && condition.is !== null && !memberIds.has(condition.is))
				return "Choose a member or Unassigned for the condition.";
			if (condition.kind === "label" && (!condition.has || !labelIds.has(condition.has)))
				return "A condition still asks you to pick a label.";
			if (condition.kind === "text" && !condition.contains.trim())
				return "A text condition has nothing to look for.";
		}
		for (const action of draft.actions) {
			if (action.kind === "setStatus" && !statusKeys.some(({ key }) => key === action.status))
				return "Choose the status to set.";
			if (action.kind === "assign" && action.memberId !== null && !memberIds.has(action.memberId))
				return "Choose a member or Unassign for the assignment.";
			if (
				(action.kind === "addLabel" || action.kind === "removeLabel") &&
				(!action.labelId || !labelIds.has(action.labelId))
			)
				return "A label action still asks you to pick a label.";
			if (
				action.kind === "moveToCycle" &&
				action.cycleId !== null &&
				cycles.get(action.cycleId)?.completedAt !== null
			)
				return "Choose a cycle or take the issue out of its cycle.";
			if (
				action.kind === "createLinkedIssue" &&
				(!action.templateId || !templateIds.has(action.templateId))
			)
				return "The linked-issue action still asks you to pick a template.";
			if (action.kind === "comment" && !action.body.trim())
				return "The comment action has nothing to say.";
		}
		return null;
	};

	function onSubmit(event: FormEvent) {
		event.preventDefault();
		const missing = incomplete();
		if (missing) {
			setError(missing);
			return;
		}
		const fields = {
			name: draft.name.trim(),
			enabled: draft.enabled,
			trigger:
				draft.trigger.kind === "issue.updated" && draft.trigger.fields.length === 0
					? { kind: "issue.updated" as const, fields: [] }
					: draft.trigger,
			conditions: draft.conditions,
			actions: draft.actions,
		};
		const mutation = rule
			? {
					name: "rule.update" as const,
					args: { id: rule.id, patch: fields },
				}
			: { name: "rule.create" as const, args: { id: uuidv7(), ...fields } };
		const parsed = v.safeParse(mutationSchema, mutation);
		if (!parsed.success) {
			setError(parsed.issues[0]?.message ?? "Check the rule");
			return;
		}
		if (send(client, mutation)) onClose();
	}

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{rule ? `Edit ${rule.name}` : "Create a rule"}</DialogTitle>
					<DialogDescription>
						When its trigger happens and every condition holds, the rule does its actions as itself,
						inside the same write.
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={onSubmit} className="space-y-5">
					<div className="space-y-2">
						<Label htmlFor="rule-name">Name</Label>
						<Input
							id="rule-name"
							value={draft.name}
							onChange={(event) => patch({ name: event.target.value })}
							maxLength={128}
							placeholder="Triage bugs"
							required
						/>
					</div>
					<TriggerEditor trigger={draft.trigger} onChange={(trigger) => patch({ trigger })} />
					<ConditionsEditor
						conditions={draft.conditions}
						onChange={(conditions) => patch({ conditions })}
					/>
					<ActionsEditor actions={draft.actions} onChange={(actions) => patch({ actions })} />
					<RulePreviewPanel draft={draft} />
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter className="gap-2">
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={!draft.name.trim() || draft.actions.length === 0}>
							{rule ? "Save" : "Create rule"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function TriggerEditor({
	trigger,
	onChange,
}: {
	trigger: RuleTrigger;
	onChange: (trigger: RuleTrigger) => void;
}) {
	return (
		<fieldset className="space-y-2">
			<legend className="text-sm font-medium">When</legend>
			<select
				aria-label="Trigger"
				className={selectClass}
				value={trigger.kind}
				onChange={(event) => {
					const kind = event.target.value as RuleTrigger["kind"];
					onChange(
						kind === "issue.updated"
							? { kind, fields: [] }
							: kind === "issue.created"
								? { kind }
								: { kind },
					);
				}}
			>
				{(Object.keys(TEXT_FORM.triggerKinds) as RuleTrigger["kind"][]).map((kind) => (
					<option key={kind} value={kind}>
						{TEXT_FORM.triggerKinds[kind]}
					</option>
				))}
			</select>
			{trigger.kind === "issue.updated" && (
				<div className="space-y-1.5 pt-1">
					<p className="text-sm text-muted-foreground">
						Only when one of these changes; none picked means any change.
					</p>
					<div className="flex flex-wrap gap-x-4 gap-y-1.5">
						{RULE_TRIGGER_FIELDS.map((field) => (
							<span key={field} className="flex items-center gap-2 text-sm">
								<Checkbox
									aria-label={TEXT.fieldNames[field]}
									checked={trigger.fields.includes(field)}
									onCheckedChange={(checked) =>
										onChange({
											kind: "issue.updated",
											fields: checked
												? [...trigger.fields, field]
												: trigger.fields.filter((each) => each !== field),
										})
									}
								/>
								{TEXT.fieldNames[field]}
							</span>
						))}
					</div>
				</div>
			)}
		</fieldset>
	);
}

function defaultCondition(kind: RuleCondition["kind"]): RuleCondition {
	switch (kind) {
		case "status":
			return { kind, is: "" };
		case "priority":
			return { kind, is: 1 };
		case "assignee":
			return { kind, is: null };
		case "team":
			return { kind, is: "" };
		case "label":
			return { kind, has: "" };
		case "text":
			return { kind, contains: "" };
		case "actor":
			return { kind, is: "" };
		case "actorRole":
			return { kind, is: "agent" };
	}
}

function ConditionsEditor({
	conditions,
	onChange,
}: {
	conditions: RuleCondition[];
	onChange: (conditions: RuleCondition[]) => void;
}) {
	const [adding, setAdding] = useState<RuleCondition["kind"]>("status");
	const [keys, setKeys] = useRowKeys(conditions.length);
	return (
		<fieldset className="space-y-2">
			<legend className="text-sm font-medium">If — every one of these holds</legend>
			{conditions.map((condition, index) => (
				<ConditionRow
					key={keys[index]}
					condition={condition}
					onChange={(next) => onChange(conditions.map((each, i) => (i === index ? next : each)))}
					onRemove={() => {
						setKeys((now) => now.filter((_, i) => i !== index));
						onChange(conditions.filter((_, i) => i !== index));
					}}
				/>
			))}
			{conditions.length < MAX_RULE_CONDITIONS && (
				<div className="flex items-center gap-2">
					<select
						aria-label="Condition to add"
						className={selectClass}
						value={adding}
						onChange={(event) => setAdding(event.target.value as RuleCondition["kind"])}
					>
						{(Object.keys(TEXT_FORM.conditionKinds) as RuleCondition["kind"][]).map((kind) => (
							<option key={kind} value={kind}>
								{TEXT_FORM.conditionKinds[kind]}
							</option>
						))}
					</select>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							setKeys((now) => [...now, crypto.randomUUID()]);
							onChange([...conditions, defaultCondition(adding)]);
						}}
					>
						<Plus />
						Add condition
					</Button>
				</div>
			)}
		</fieldset>
	);
}

function ConditionRow({
	condition,
	onChange,
	onRemove,
}: {
	condition: RuleCondition;
	onChange: (condition: RuleCondition) => void;
	onRemove: () => void;
}) {
	return (
		<div className="flex items-center gap-2">
			<span className="min-w-44 text-sm text-muted-foreground">
				{TEXT_FORM.conditionKinds[condition.kind]}
			</span>
			<ConditionValue condition={condition} onChange={onChange} />
			<Button
				type="button"
				variant="ghost"
				size="sm"
				aria-label="Remove condition"
				onClick={onRemove}
			>
				<X />
			</Button>
		</div>
	);
}

function useStatusKeys(): { key: string; name: string }[] {
	const statuses = useStatuses();
	const byKey = new Map<string, string>();
	for (const status of statuses.values()) {
		if (status.removedAt === null && !byKey.has(status.key)) byKey.set(status.key, status.name);
	}
	return [...byKey.entries()].map(([key, name]) => ({ key, name }));
}

function StatusSelect({
	label,
	value,
	onChange,
}: {
	label: string;
	value: string;
	onChange: (key: string) => void;
}) {
	const statuses = useStatusKeys();
	return (
		<select
			aria-label={label}
			className={selectClass}
			value={statuses.some(({ key }) => key === value) ? value : ""}
			onChange={(event) => onChange(event.target.value)}
		>
			<option value="">Choose a status</option>
			{statuses.map(({ key, name }) => (
				<option key={key} value={key}>
					{name}
				</option>
			))}
		</select>
	);
}

function ConditionValue({
	condition,
	onChange,
}: {
	condition: RuleCondition;
	onChange: (condition: RuleCondition) => void;
}) {
	const teams = useTeams();
	const labels = useLabels();
	const members = useActiveMembers();
	switch (condition.kind) {
		case "status":
			return (
				<StatusSelect
					label="Condition status"
					value={condition.is}
					onChange={(is) => onChange({ ...condition, is })}
				/>
			);
		case "priority":
			return (
				<select
					aria-label="Priority"
					className={selectClass}
					value={condition.is}
					onChange={(event) =>
						onChange({ ...condition, is: Number(event.target.value) as 1 | 2 | 3 | 4 })
					}
				>
					{TEXT_FORM.priorities.map(({ value, name }) => (
						<option key={value} value={value}>
							{name}
						</option>
					))}
				</select>
			);
		case "assignee": {
			const unassigned = " ";
			const value = condition.is === null ? unassigned : condition.is;
			const known = value === unassigned || members.some(({ id }) => id === value);
			return (
				<select
					aria-label="Assignee"
					className={selectClass}
					value={known ? value : ""}
					onChange={(event) =>
						onChange({
							...condition,
							is: event.target.value === unassigned ? null : event.target.value,
						})
					}
				>
					<option value="" disabled>
						Pick a member
					</option>
					<option value={unassigned}>Unassigned</option>
					{members.map((member) => (
						<option key={member.id} value={member.id}>
							{member.name}
						</option>
					))}
				</select>
			);
		}
		case "team":
			return (
				<select
					aria-label="Team"
					className={selectClass}
					value={condition.is}
					onChange={(event) => onChange({ ...condition, is: event.target.value })}
				>
					<option value="">Pick a team</option>
					{teams.map((team) => (
						<option key={team.id} value={team.id}>
							{team.key} — {team.name}
						</option>
					))}
				</select>
			);
		case "label":
			return (
				<select
					aria-label="Label"
					className={selectClass}
					value={labels.some(({ id }) => id === condition.has) ? condition.has : ""}
					onChange={(event) => onChange({ ...condition, has: event.target.value })}
				>
					<option value="">Pick a label</option>
					{labels.map((label) => (
						<option key={label.id} value={label.id}>
							{label.name}
						</option>
					))}
				</select>
			);
		case "text":
			return (
				<Input
					aria-label="Text to contain"
					value={condition.contains}
					onChange={(event) => onChange({ ...condition, contains: event.target.value })}
					placeholder="security"
				/>
			);
		case "actor":
			return (
				<select
					aria-label="Member"
					className={selectClass}
					value={members.some(({ id }) => id === condition.is) ? condition.is : ""}
					onChange={(event) => onChange({ ...condition, is: event.target.value })}
				>
					<option value="">Pick a member</option>
					{members.map((member) => (
						<option key={member.id} value={member.id}>
							{member.name}
						</option>
					))}
				</select>
			);
		case "actorRole":
			return (
				<select
					aria-label="Role"
					className={selectClass}
					value={condition.is}
					onChange={(event) => onChange({ ...condition, is: event.target.value as never })}
				>
					{MEMBER_ROLES.map((role) => (
						<option key={role} value={role}>
							{role}
						</option>
					))}
				</select>
			);
	}
}

function defaultAction(kind: RuleAction["kind"]): RuleAction {
	switch (kind) {
		case "setStatus":
			return { kind, status: "" };
		case "setPriority":
			return { kind, priority: 1 };
		case "assign":
			return { kind, memberId: null };
		case "addLabel":
			return { kind, labelId: "" };
		case "removeLabel":
			return { kind, labelId: "" };
		case "comment":
			return { kind, body: "" };
		case "moveToCycle":
			return { kind, cycleId: null };
		case "createLinkedIssue":
			return { kind, templateId: "", relation: "related" };
	}
}

function ActionsEditor({
	actions,
	onChange,
}: {
	actions: RuleAction[];
	onChange: (actions: RuleAction[]) => void;
}) {
	const [adding, setAdding] = useState<RuleAction["kind"]>("setStatus");
	const [keys, setKeys] = useRowKeys(actions.length);
	return (
		<fieldset className="space-y-2">
			<legend className="text-sm font-medium">Then — do these, in order</legend>
			{actions.length === 0 && (
				<p className="text-sm text-muted-foreground">A rule needs at least one action.</p>
			)}
			{actions.map((action, index) => (
				<ActionRow
					key={keys[index]}
					action={action}
					onChange={(next) => onChange(actions.map((each, i) => (i === index ? next : each)))}
					onRemove={() => {
						setKeys((now) => now.filter((_, i) => i !== index));
						onChange(actions.filter((_, i) => i !== index));
					}}
				/>
			))}
			{actions.length < MAX_RULE_ACTIONS && (
				<div className="flex items-center gap-2">
					<select
						aria-label="Action to add"
						className={selectClass}
						value={adding}
						onChange={(event) => setAdding(event.target.value as RuleAction["kind"])}
					>
						{(Object.keys(TEXT_FORM.actionKinds) as RuleAction["kind"][]).map((kind) => (
							<option key={kind} value={kind}>
								{TEXT_FORM.actionKinds[kind]}
							</option>
						))}
					</select>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							setKeys((now) => [...now, crypto.randomUUID()]);
							onChange([...actions, defaultAction(adding)]);
						}}
					>
						<Plus />
						Add action
					</Button>
				</div>
			)}
		</fieldset>
	);
}

function ActionRow({
	action,
	onChange,
	onRemove,
}: {
	action: RuleAction;
	onChange: (action: RuleAction) => void;
	onRemove: () => void;
}) {
	return (
		<div className="flex items-start gap-2">
			<span className="min-w-44 pt-2 text-sm text-muted-foreground">
				{TEXT_FORM.actionKinds[action.kind]}
			</span>
			<div className="min-w-0 flex-1">
				<ActionValue action={action} onChange={onChange} />
			</div>
			<Button type="button" variant="ghost" size="sm" aria-label="Remove action" onClick={onRemove}>
				<X />
			</Button>
		</div>
	);
}

function ActionValue({
	action,
	onChange,
}: {
	action: RuleAction;
	onChange: (action: RuleAction) => void;
}) {
	const labels = useLabels();
	const members = useActiveMembers();
	const templates = useTemplates();
	const cycles = useCyclesById();
	switch (action.kind) {
		case "setStatus":
			return (
				<StatusSelect
					label="New status"
					value={action.status}
					onChange={(status) => onChange({ ...action, status })}
				/>
			);
		case "setPriority":
			return (
				<select
					aria-label="Priority"
					className={selectClass}
					value={action.priority}
					onChange={(event) =>
						onChange({ ...action, priority: Number(event.target.value) as 1 | 2 | 3 | 4 })
					}
				>
					{TEXT_FORM.priorities.map(({ value, name }) => (
						<option key={value} value={value}>
							{name}
						</option>
					))}
				</select>
			);
		case "assign": {
			const unassigned = " ";
			const value = action.memberId ?? unassigned;
			const known = value === unassigned || members.some(({ id }) => id === value);
			return (
				<select
					aria-label="Member"
					className={selectClass}
					value={known ? value : ""}
					onChange={(event) =>
						onChange({
							...action,
							memberId: event.target.value === unassigned ? null : event.target.value,
						})
					}
				>
					<option value="" disabled>
						Pick a member
					</option>
					<option value={unassigned}>Unassign</option>
					{members.map((member) => (
						<option key={member.id} value={member.id}>
							{member.name}
							{member.role === "agent" ? " (agent)" : ""}
						</option>
					))}
				</select>
			);
		}
		case "addLabel":
		case "removeLabel":
			return (
				<select
					aria-label="Label"
					className={selectClass}
					value={labels.some(({ id }) => id === action.labelId) ? action.labelId : ""}
					onChange={(event) => onChange({ ...action, labelId: event.target.value })}
				>
					<option value="">Pick a label</option>
					{labels.map((label) => (
						<option key={label.id} value={label.id}>
							{label.name}
						</option>
					))}
				</select>
			);
		case "comment":
			return (
				<div className="space-y-1">
					<Textarea
						aria-label="Comment text"
						value={action.body}
						onChange={(event) => onChange({ ...action, body: event.target.value })}
						placeholder={"Thanks for filing {{key}} — {{actor}}, noted."}
						rows={2}
					/>
					<p className="text-xs text-muted-foreground">
						{"{{key}}, {{title}} and {{actor}} fill in when the rule writes the comment."}
					</p>
				</div>
			);
		case "moveToCycle": {
			const unavailable = " ";
			const needsCycle =
				action.cycleId !== null && cycles.get(action.cycleId)?.completedAt !== null;
			return (
				<select
					aria-label="Cycle"
					className={selectClass}
					value={needsCycle ? unavailable : (action.cycleId ?? "")}
					onChange={(event) => onChange({ ...action, cycleId: event.target.value || null })}
				>
					<option value={unavailable} disabled>
						Pick a cycle
					</option>
					<option value="">Out of its cycle</option>
					{[...cycles.values()]
						.filter((cycle) => cycle.completedAt === null)
						.map((cycle) => (
							<option key={cycle.id} value={cycle.id}>
								{cycleName(cycle)}
							</option>
						))}
				</select>
			);
		}
		case "createLinkedIssue":
			return (
				<select
					aria-label="Template"
					className={selectClass}
					value={templates.some(({ id }) => id === action.templateId) ? action.templateId : ""}
					onChange={(event) => onChange({ ...action, templateId: event.target.value })}
				>
					<option value="">Pick a template</option>
					{templates.map((template) => (
						<option key={template.id} value={template.id}>
							{template.name}
						</option>
					))}
				</select>
			);
	}
}
