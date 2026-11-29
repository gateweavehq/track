import type { Rule, RuleLog } from "@gateweave/track-protocol";
import { useSyncClient } from "@gateweave/track-sync-client/react";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";
import { formatRelative } from "#/lib/dates";
import { send } from "#/lib/mutations";
import {
	useCyclesById,
	useIssuesById,
	useLabels,
	useMembersById,
	useRuleLogs,
	useRules,
	useStatuses,
	useTeams,
	useTemplates,
} from "#/lib/queries";
import { describeRule, RECIPES, type Recipe, type RuleNames, TEXT } from "#/lib/rules";
import { RuleDialog } from "./rule-form";

export function RulesSettings() {
	const admin = isAdmin(useMyRole());
	const rules = useRules();
	const [editing, setEditing] = useState<Rule | "new" | Recipe | null>(null);

	return (
		<section aria-labelledby="rules-heading" className="space-y-4">
			<div className="flex items-end justify-between gap-4">
				<div className="space-y-1">
					<h2 id="rules-heading" className="text-base font-semibold">
						Rules
					</h2>
					<p className="text-sm text-muted-foreground">
						Rules answer the workspace's writes: when the trigger happens and every condition holds,
						the rule does its actions as itself, inside the same write. A rule that fires fifty
						times in an hour pauses itself until someone switches it back on.
					</p>
				</div>
				{admin && (
					<Button size="sm" onClick={() => setEditing("new")}>
						<Plus />
						Create rule
					</Button>
				)}
			</div>
			{rules.length === 0 ? (
				<Recipes onPick={(recipe) => setEditing(recipe)} admin={admin} empty />
			) : (
				<>
					<ul className="divide-y rounded-lg border">
						{rules.map((rule) => (
							<RuleRow key={rule.id} rule={rule} admin={admin} onEdit={() => setEditing(rule)} />
						))}
					</ul>
					<Recipes onPick={(recipe) => setEditing(recipe)} admin={admin} empty={false} />
				</>
			)}
			{editing && (
				<RuleDialog
					rule={editing !== "new" && "trigger" in editing ? editing : undefined}
					recipe={editing !== "new" && "rule" in editing ? editing : undefined}
					onClose={() => setEditing(null)}
				/>
			)}
		</section>
	);
}

function Recipes({
	onPick,
	admin,
	empty,
}: {
	onPick: (recipe: Recipe) => void;
	admin: boolean;
	empty: boolean;
}) {
	if (!admin) {
		return empty ? (
			<p className="rounded-lg border px-4 py-6 text-center text-sm text-muted-foreground">
				No rules yet. An admin can make one here.
			</p>
		) : null;
	}
	return (
		<section aria-label="Recipes" className="space-y-2">
			<h3 className="text-sm font-medium text-muted-foreground">Start from a recipe</h3>
			<ul className="grid gap-2 sm:grid-cols-2">
				{RECIPES.map((recipe) => (
					<li key={recipe.id}>
						<button
							type="button"
							onClick={() => onPick(recipe)}
							className="w-full space-y-1 rounded-lg border px-4 py-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
						>
							<span className="block text-sm font-medium">{recipe.name}</span>
							<span className="block text-xs text-muted-foreground">{recipe.blurb}</span>
						</button>
					</li>
				))}
			</ul>
		</section>
	);
}

/** The synced names the descriptions read, gathered once for the list. */
function useRuleNames(): RuleNames {
	return {
		teams: useTeams(),
		statuses: [...useStatuses().values()].filter((status) => status.removedAt === null),
		labels: useLabels(),
		members: useMembersById(),
		templates: useTemplates(),
		cycles: useCyclesById(),
	};
}

function RuleRow({ rule, admin, onEdit }: { rule: Rule; admin: boolean; onEdit: () => void }) {
	const client = useSyncClient();
	const names = useRuleNames();
	const [logging, setLogging] = useState(false);
	const [deleting, setDeleting] = useState(false);

	return (
		<li className="space-y-2 px-4 py-3">
			<div className="flex items-center gap-3">
				<span className="min-w-0 flex-1 truncate text-sm font-medium">
					{rule.name}
					{!rule.enabled && (
						<span className="ml-2 rounded-sm bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-600 dark:text-amber-500">
							paused
						</span>
					)}
				</span>
				<Button variant="ghost" size="sm" onClick={() => setLogging(true)}>
					Log
				</Button>
				{admin && (
					<>
						<Button
							variant="ghost"
							size="sm"
							onClick={() =>
								send(client, {
									name: "rule.update",
									args: { id: rule.id, patch: { enabled: !rule.enabled } },
								})
							}
						>
							{rule.enabled ? "Pause" : "Resume"}
						</Button>
						<Button variant="ghost" size="sm" onClick={onEdit}>
							Edit
						</Button>
						<Button variant="ghost" size="sm" onClick={() => setDeleting(true)}>
							Delete
						</Button>
					</>
				)}
			</div>
			<p className="text-sm text-muted-foreground">{describeRule(rule, names)}</p>
			{logging && <RuleLogDialog rule={rule} onClose={() => setLogging(false)} />}
			{deleting && (
				<ConfirmDialog
					title={`Delete ${rule.name}?`}
					confirmLabel="Delete rule"
					onConfirm={() => {
						send(client, { name: "rule.delete", args: { id: rule.id } });
					}}
					onClose={() => setDeleting(false)}
				>
					The rule stops answering writes, and its log goes with it. What it did to issues stays
					written on them.
				</ConfirmDialog>
			)}
		</li>
	);
}

function RuleLogDialog({ rule, onClose }: { rule: Rule; onClose: () => void }) {
	const entries = useRuleLogs(rule.id);
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{rule.name} — log</DialogTitle>
					<DialogDescription>
						What the rule did and why it did not, newest first. It keeps its newest hundred.
					</DialogDescription>
				</DialogHeader>
				{entries.length === 0 ? (
					<p className="py-4 text-center text-sm text-muted-foreground">
						Nothing yet — the rule has not been set off.
					</p>
				) : (
					<ul className="divide-y">
						{entries.map((entry) => (
							<LogRow key={entry.id} entry={entry} />
						))}
					</ul>
				)}
			</DialogContent>
		</Dialog>
	);
}

function LogRow({ entry }: { entry: RuleLog }) {
	const issues = useIssuesById();
	const teams = useTeams();
	const workspace = useWorkspace();
	const issue = entry.issueId ? issues.get(entry.issueId) : undefined;
	const team = issue ? teams.find((each) => each.id === issue.teamId) : undefined;
	const key = issue && team ? `${team.key}-${issue.number}` : null;
	return (
		<li className="space-y-0.5 px-1 py-2.5">
			<div className="flex items-baseline gap-2">
				<LogKind kind={entry.kind} />
				<span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
					{entry.detail ? detailWords(entry) : (kindWords(entry.kind) ?? "")}
				</span>
				<span className="shrink-0 text-xs text-muted-foreground">{formatRelative(entry.at)}</span>
			</div>
			{key && workspace && (
				<Link
					to="/$workspace/issue/$issueKey"
					params={{ workspace: workspace.slug, issueKey: key }}
					className="font-mono text-xs text-muted-foreground outline-none hover:underline focus-visible:underline"
				>
					{key}
				</Link>
			)}
		</li>
	);
}

function kindWords(kind: RuleLog["kind"]): string | null {
	switch (kind) {
		case "fired":
			return "did its actions";
		case "paused":
			return "paused itself";
		default:
			return null;
	}
}

function detailWords(entry: RuleLog): string {
	if (entry.kind === "failed" && entry.detail === "action") return "an action failed to apply";
	const reason = entry.detail ? TEXT.skipReasons[entry.detail] : undefined;
	if (reason) {
		return entry.kind === "paused" ? `paused at ${reason}` : `skipped — ${reason}`;
	}
	return entry.detail ?? "";
}

function LogKind({ kind }: { kind: RuleLog["kind"] }) {
	const tone =
		kind === "fired"
			? "text-green-600 dark:text-green-500"
			: kind === "failed"
				? "text-destructive"
				: "text-amber-600 dark:text-amber-500";
	return <span className={`shrink-0 text-xs font-medium ${tone}`}>{TEXT.logKinds[kind]}</span>;
}
