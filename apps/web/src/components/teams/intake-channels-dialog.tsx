import type { Team } from "@gateweave/track-protocol";
import { useSyncClient } from "@gateweave/track-sync-client/react";
import { Copy } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { useWorkspace } from "#/components/workspace/context";
import { getIntakeOptions, intakeFormUrl } from "#/lib/intake";
import { intakeAddress } from "#/lib/intake-email";
import { NOBODY_FOLLOWS, nobodyFollowsIntake } from "#/lib/intake-followers";
import { readIntakeKeys } from "#/lib/intake-keys";
import { useTeams } from "#/lib/queries";

type IntakeOptions = Awaited<ReturnType<typeof getIntakeOptions>>;

/**
 * Turns a team's ways in for people without an account on or off, and shares them: a public
 * request form, and an email address. Each files what it gets into the team's intake. Admins
 * only; the server checks again.
 */
export function IntakeChannelsDialog({
	team: initial,
	onClose,
}: {
	team: Team;
	onClose: () => void;
}) {
	const client = useSyncClient();
	const { id: workspaceId } = useWorkspace();
	// The live team, so a link or address shows up once the server has made it.
	const team = useTeams().find((each) => each.id === initial.id) ?? initial;
	// Offline, the server cannot say what it allows; the switches work all the same.
	const [options, setOptions] = useState<IntakeOptions | null>(null);
	useEffect(() => {
		let current = true;
		getIntakeOptions()
			.then((value) => current && setOptions(value))
			.catch(() => current && setOptions(null));
		return () => {
			current = false;
		};
	}, []);

	// The keys themselves never replicate: they are read from the server when the dialog opens,
	// and read again whenever the team changes, since turning a way in anew replaces its key
	// without changing the flag. A read is bound to the workspace, team and revision it started
	// at, and only a read that still matches is ever shown: while one is in flight after a turn
	// or a renew, nothing is offered, so no retired value can be copied. Offline the keys stay
	// missing, and the switches work all the same.
	type Keys = { formKey: string | null; emailKey: string | null };
	const [read, setRead] = useState<{
		workspace: string;
		team: string;
		revision: number;
		epoch: number;
		keys: Keys | null;
	} | null>(null);
	// The replica moves optimistically, so `team.updatedAt` can advance before the server has
	// even seen the mutation: a read issued then — or one still in flight from before it — can
	// answer with the keys that very mutation retires, however their revisions line up. Each
	// mutation here steps an epoch that invalidates every earlier read; while one is
	// unacknowledged nothing is read at all, and the acknowledgement — or refusal, which
	// retires nothing — starts the fresh read that alone can offer values again.
	const [unacknowledged, setUnacknowledged] = useState(0);
	const [epoch, setEpoch] = useState(0);
	const teamChanged = team.updatedAt;
	useEffect(() => {
		if (unacknowledged > 0) return;
		let current = true;
		const issuedAt = epoch;
		readIntakeKeys(workspaceId, team.id)
			.then((keys) => {
				if (current)
					setRead({
						workspace: workspaceId,
						team: team.id,
						revision: teamChanged,
						epoch: issuedAt,
						keys,
					});
			})
			.catch(() => {
				if (current)
					setRead({
						workspace: workspaceId,
						team: team.id,
						revision: teamChanged,
						epoch: issuedAt,
						keys: null,
					});
			});
		return () => {
			current = false;
		};
	}, [workspaceId, team.id, teamChanged, epoch, unacknowledged]);

	const update = (patch: { intakeForm?: boolean; intakeEmail?: boolean }) => {
		setRead(null);
		let settled: Promise<number>;
		try {
			settled = client.mutate({ name: "team.update", args: { id: team.id, patch } });
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "That change could not be sent.");
			return;
		}
		setEpoch((turn) => turn + 1);
		setUnacknowledged((count) => count + 1);
		const done = () => {
			setUnacknowledged((count) => Math.max(0, count - 1));
		};
		settled.then(done, done);
	};

	const keys =
		unacknowledged === 0 &&
		read &&
		read.workspace === workspaceId &&
		read.team === team.id &&
		read.revision === team.updatedAt &&
		read.epoch === epoch
			? read.keys
			: null;
	const formUrl =
		team.intakeForm && keys?.formKey ? intakeFormUrl(workspaceId, keys.formKey) : null;
	const domain = options?.emailDomain;
	const address =
		team.intakeEmail && keys?.emailKey && domain
			? intakeAddress(workspaceId, keys.emailKey, domain)
			: null;

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle>Intake for {team.name}</DialogTitle>
					<DialogDescription>
						People without an account can send requests to the team's intake, where someone on the
						team accepts or declines each one. Turning one on makes you follow the intake, so you
						hear of what comes in. Anyone can follow it or stop from its page.
					</DialogDescription>
					{nobodyFollowsIntake(team) && (
						<p role="status" className="text-sm text-amber-700 dark:text-amber-400">
							{NOBODY_FOLLOWS} Follow it from the intake page.
						</p>
					)}
				</DialogHeader>
				<Channel
					title="Request form"
					description="Anyone with the link can fill in a form."
					value={formUrl}
					valueLabel="Form link"
					on={team.intakeForm}
					offText="The form is off."
					renewLabel="New link"
					thing="form link"
					unavailable={
						options?.forms === false &&
						"This server takes no requests through forms until its admin sets Turnstile's keys (TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY). See the self-hosting guide."
					}
					onTurn={(intakeForm) => update({ intakeForm })}
				/>
				<Channel
					title="Email address"
					description="Email sent to it, or forwarded from your support address, becomes a request."
					value={address}
					valueLabel="Intake address"
					on={team.intakeEmail}
					offText="The address is off."
					renewLabel="New address"
					thing="intake address"
					unavailable={
						options !== null &&
						domain === null &&
						"This server takes no email until its admin routes a domain to it and sets INTAKE_EMAIL_DOMAIN. See the self-hosting guide."
					}
					onTurn={(intakeEmail) => update({ intakeEmail })}
				/>
			</DialogContent>
		</Dialog>
	);
}

function Channel({
	title,
	description,
	value,
	valueLabel,
	on,
	offText,
	renewLabel,
	thing,
	unavailable,
	onTurn,
}: {
	title: string;
	description: string;
	value: string | null;
	valueLabel: string;
	on: boolean;
	offText: string;
	renewLabel: string;
	/** What is retired by a new one or by turning this off. */
	thing: string;
	unavailable: ReactNode;
	onTurn: (on: boolean) => void;
}) {
	const heading = useId();
	const [asking, setAsking] = useState<"renew" | "off" | null>(null);

	async function copy() {
		if (!value) return;
		try {
			await navigator.clipboard.writeText(value);
			toast.success(`${valueLabel} copied`);
		} catch {
			toast.error("Could not copy it", { description: value });
		}
	}

	return (
		<section aria-labelledby={heading} className="space-y-2 rounded-md border p-3">
			<div className="flex items-start justify-between gap-3">
				<div className="space-y-0.5">
					<h3 id={heading} className="text-sm font-medium">
						{title}
					</h3>
					<p className="text-xs text-muted-foreground">{description}</p>
				</div>
				<div className="flex shrink-0 gap-1">
					{on ? (
						<>
							{/* Keyed, so no button turns into another and fades between their colors. */}
							<Button key="renew" variant="ghost" size="sm" onClick={() => setAsking("renew")}>
								{renewLabel}
							</Button>
							<Button key="off" variant="outline" size="sm" onClick={() => setAsking("off")}>
								Turn off
							</Button>
						</>
					) : (
						<Button key="on" size="sm" onClick={() => onTurn(true)}>
							Turn on
						</Button>
					)}
				</div>
			</div>
			{unavailable && (
				<p role="alert" className="rounded-md bg-muted/60 px-3 py-2 text-xs">
					{unavailable}
				</p>
			)}
			{value ? (
				<div className="flex items-center gap-2">
					<input
						readOnly
						value={value}
						aria-label={valueLabel}
						onFocus={(event) => event.currentTarget.select()}
						className="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 font-mono text-xs"
					/>
					<Button variant="outline" size="sm" onClick={copy}>
						<Copy />
						Copy
					</Button>
				</div>
			) : (
				<p className="text-xs text-muted-foreground">
					{on ? "It is on, but this server does not say where." : offText}
				</p>
			)}
			{value && (
				<p className="text-xs text-muted-foreground">
					A new one retires this one, as turning it off does.
				</p>
			)}
			{asking && (
				<ConfirmDialog
					title={asking === "off" ? `Turn off the ${thing}?` : `Replace the ${thing}?`}
					confirmLabel={asking === "off" ? "Turn off" : renewLabel}
					onConfirm={() => onTurn(asking === "renew")}
					onClose={() => setAsking(null)}
				>
					The current {thing} stops working at once and never comes back.
				</ConfirmDialog>
			)}
		</section>
	);
}
