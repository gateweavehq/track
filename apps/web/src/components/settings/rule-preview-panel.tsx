import {
	RULE_TRIGGER_FIELDS,
	type RuleAction,
	type RuleCondition,
	type RuleTriggerField,
} from "@gateweave/track-protocol";
import { useEffect, useMemo, useState } from "react";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { useWorkspace } from "#/components/workspace/context";
import {
	useActiveIssuesById,
	useActiveMembers,
	useCyclesById,
	useLabels,
	useMembersById,
	useStatuses,
	useTeams,
	useTemplates,
} from "#/lib/queries";
import { previewWorkspaceRule, type RulePreview } from "#/lib/rule-preview";
import { describeAction, describeCondition, type RuleNames, TEXT } from "#/lib/rules";
import type { RuleDraft } from "./rule-form";
import { selectClass } from "./source-form";

function useNames(): RuleNames {
	return {
		teams: useTeams(),
		statuses: [...useStatuses().values()].filter((status) => status.removedAt === null),
		labels: useLabels(),
		members: useMembersById(),
		templates: useTemplates(),
		cycles: useCyclesById(),
	};
}

function actorNeeded(conditions: RuleCondition[], actions: RuleAction[]): boolean {
	return (
		conditions.some((condition) => condition.kind === "actor" || condition.kind === "actorRole") ||
		actions.some((action) => action.kind === "comment" && action.body.includes("{{actor}}"))
	);
}

/** The read-only preview inside Create and Edit rule, against the current issue snapshot. */
export function RulePreviewPanel({ draft }: { draft: RuleDraft }) {
	const workspace = useWorkspace();
	const members = useActiveMembers();
	const issuesById = useActiveIssuesById();
	const teams = useTeams();
	const names = useNames();
	const issues = useMemo(
		() => [...issuesById.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50),
		[issuesById],
	);
	const [pickedIssue, setPickedIssue] = useState("");
	const issue = issues.find(({ id }) => id === pickedIssue) ?? issues[0];
	const issueId = issue?.id ?? "";
	const needsActor = actorNeeded(draft.conditions, draft.actions);
	const [actorId, setActorId] = useState(workspace.userId);
	const [changedFields, setChangedFields] = useState<RuleTriggerField[]>([]);
	const [outcome, setOutcome] = useState<{
		fingerprint: string;
		preview: RulePreview | null;
		error: string | null;
	} | null>(null);
	const [running, setRunning] = useState(false);

	useEffect(() => {
		setChangedFields(draft.trigger.kind === "issue.updated" ? draft.trigger.fields : []);
	}, [draft.trigger]);
	const previewFields = draft.trigger.kind === "issue.updated" ? [...changedFields].sort() : [];
	const previewActor = needsActor ? actorId : null;
	const fingerprint = JSON.stringify([
		issueId,
		issue?.version,
		draft.trigger,
		draft.conditions,
		draft.actions,
		previewFields,
		previewActor,
	]);
	const current = outcome?.fingerprint === fingerprint ? outcome : null;

	const keyOf = (id: string) => {
		const issue = issuesById.get(id);
		const team = issue ? teams.find((each) => each.id === issue.teamId) : undefined;
		return issue && team ? `${team.key}-${issue.number}` : id;
	};
	const toggleField = (field: RuleTriggerField, checked: boolean) => {
		setChangedFields((now) =>
			checked ? [...new Set([...now, field])] : now.filter((each) => each !== field),
		);
	};
	const run = async () => {
		setRunning(true);
		try {
			const result = await previewWorkspaceRule({
				data: {
					workspace: workspace.slug,
					input: {
						issueId,
						trigger: draft.trigger,
						conditions: draft.conditions,
						actions: draft.actions,
						changedFields: previewFields,
						actorId: previewActor,
					},
				},
			});
			setOutcome({
				fingerprint,
				preview: result.ok ? result.value : null,
				error: result.ok ? null : result.message,
			});
		} catch {
			setOutcome({
				fingerprint,
				preview: null,
				error: "The preview could not reach the workspace.",
			});
		} finally {
			setRunning(false);
		}
	};

	return (
		<section aria-labelledby="rule-preview-heading" className="space-y-3 rounded-lg border p-3">
			<div className="space-y-1">
				<h3 id="rule-preview-heading" className="text-sm font-medium">
					Preview on a current issue
				</h3>
				<p className="text-xs text-muted-foreground">
					This reads the issue as it is now and writes nothing. It is not a historical replay.
				</p>
			</div>
			{issues.length === 0 ? (
				<p className="text-sm text-muted-foreground">There is no current issue to preview on.</p>
			) : (
				<>
					<div className="space-y-1.5">
						<label className="text-sm text-muted-foreground" htmlFor="rule-preview-issue">
							Issue
						</label>
						<select
							id="rule-preview-issue"
							className={selectClass}
							value={issueId}
							onChange={(event) => setPickedIssue(event.target.value)}
						>
							{issues.map((issue) => (
								<option key={issue.id} value={issue.id}>
									{keyOf(issue.id)} — {issue.title}
								</option>
							))}
						</select>
					</div>
					{draft.trigger.kind === "issue.updated" && (
						<div className="space-y-1.5">
							<p className="text-sm text-muted-foreground">In this preview, these fields changed</p>
							<div className="flex flex-wrap gap-x-4 gap-y-1.5">
								{RULE_TRIGGER_FIELDS.map((field) => (
									<span key={field} className="flex items-center gap-2 text-sm">
										<Checkbox
											aria-label={`Changed ${TEXT.fieldNames[field]}`}
											checked={changedFields.includes(field)}
											onCheckedChange={(checked) => toggleField(field, checked === true)}
										/>
										{TEXT.fieldNames[field]}
									</span>
								))}
							</div>
						</div>
					)}
					{needsActor && (
						<div className="space-y-1.5">
							<label className="text-sm text-muted-foreground" htmlFor="rule-preview-actor">
								Who acted
							</label>
							<select
								id="rule-preview-actor"
								className={selectClass}
								value={actorId}
								onChange={(event) => setActorId(event.target.value)}
							>
								{members.map((member) => (
									<option key={member.id} value={member.id}>
										{member.name}
									</option>
								))}
							</select>
						</div>
					)}
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={running || draft.actions.length === 0 || !issueId}
						onClick={() => void run()}
					>
						{running ? "Previewing…" : "Preview rule"}
					</Button>
					{current?.error && (
						<p role="alert" className="text-sm text-destructive">
							{current.error}
						</p>
					)}
					{current?.preview && (
						<PreviewResult preview={current.preview} draft={draft} names={names} />
					)}
				</>
			)}
		</section>
	);
}

function PreviewResult({
	preview,
	draft,
	names,
}: {
	preview: RulePreview;
	draft: RuleDraft;
	names: RuleNames;
}) {
	return (
		<div className="space-y-3 rounded-md bg-muted/50 p-3" aria-live="polite">
			<p className="text-sm font-medium">
				{preview.fires
					? `The preview matches ${preview.issue.key}.`
					: `The preview does not match ${preview.issue.key}.`}
			</p>
			{!preview.triggerMatches && (
				<p className="text-sm text-muted-foreground">
					The changed fields do not match its trigger.
				</p>
			)}
			{draft.conditions.length > 0 && (
				<div className="space-y-1">
					<p className="text-xs font-medium text-muted-foreground">Conditions</p>
					<ul className="space-y-1">
						{preview.conditions.map((result) => {
							const condition = draft.conditions[result.index];
							if (!condition) return null;
							return (
								<li key={result.index} className="text-sm">
									<span className={result.holds ? "text-green-600" : "text-amber-600"}>
										{result.holds ? "Holds" : "Does not hold"}
									</span>{" "}
									— {describeCondition(condition, names)}
								</li>
							);
						})}
					</ul>
				</div>
			)}
			<div className="space-y-1">
				<p className="text-xs font-medium text-muted-foreground">Actions, in order</p>
				<ol className="list-decimal space-y-1 pl-5">
					{preview.actions.map((result) => {
						const action = draft.actions[result.index];
						if (!action) return null;
						return (
							<li key={result.index} className="text-sm">
								{describeAction(action, names)}
								{!result.valid && (
									<span className="text-destructive"> — invalid {result.detail}</span>
								)}
								{result.comment && (
									<span className="mt-1 block rounded border bg-background px-2 py-1 text-xs text-muted-foreground">
										{result.comment}
									</span>
								)}
							</li>
						);
					})}
				</ol>
			</div>
		</div>
	);
}
