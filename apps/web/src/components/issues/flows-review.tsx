import type { FlowsTimeline } from "@gateweave/track-sync-server";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "#/components/ui/button";
import { UI_LOCALE } from "#/lib/dates";

type Review = {
	approval_id: string;
	destination: { channel: "linkedin"; account: string };
	text: string;
	source_evidence: string;
	media_digest: string;
	policy_revision: string;
	revision: string;
	expires_at: number;
	outcome: "pending" | "approved" | "rejected" | "expired" | "superseded";
	consumed: boolean;
};
type State = { review: Review; canDecide: boolean };

export function FlowsReview({ workspace, issueId }: { workspace: string; issueId: string }) {
	return (
		<IssueFlowsReview key={`${workspace}\0${issueId}`} workspace={workspace} issueId={issueId} />
	);
}

function IssueFlowsReview({ workspace, issueId }: { workspace: string; issueId: string }) {
	const [timeline, setTimeline] = useState<FlowsTimeline | null>(null);
	const [timelineFailed, setTimelineFailed] = useState(false);
	const [state, setState] = useState<State | null>(null);
	const [message, setMessage] = useState("");
	const [busy, setBusy] = useState(false);
	const [reading, setReading] = useState(true);
	const [ready, setReady] = useState(false);
	const [available, setAvailable] = useState(true);
	const [blocked, setBlocked] = useState(
		Boolean(new URLSearchParams(window.location.search).get("flows")),
	);
	const read = useRef<AbortController | null>(null);
	const timelineRead = useRef<AbortController | null>(null);
	const start = useRef<AbortController | null>(null);
	const current = useRef(0);
	const decisionAllowed = useRef(false);
	const recheck = useCallback(
		async (explicit = false) => {
			read.current?.abort();
			const controller = new AbortController();
			read.current = controller;
			const sequence = ++current.current;
			decisionAllowed.current = false;
			setReady(false);
			setReading(true);
			setMessage("");
			try {
				const response = await fetch("/api/flows-pilot/review", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ workspace, issueId }),
					signal: controller.signal,
				});
				if (controller.signal.aborted || sequence !== current.current) return;
				if (response.status === 404) {
					setAvailable(false);
					return;
				}
				if (!response.ok) throw new Error();
				const facts = (await response.json()) as State;
				if (controller.signal.aborted || sequence !== current.current) return;
				setState(facts);
				setReady(true);
				decisionAllowed.current = true;
				if (explicit) setBlocked(false);
			} catch {
				if (controller.signal.aborted || sequence !== current.current) return;
				setMessage("Review unavailable. Recheck before deciding.");
			} finally {
				if (!controller.signal.aborted && sequence === current.current) setReading(false);
			}
		},
		[workspace, issueId],
	);
	useEffect(() => {
		void recheck();
		return () => {
			// oxlint-disable-next-line react-hooks/exhaustive-deps -- a counter, not a DOM node: answers to an older request are dropped.
			current.current++;
			decisionAllowed.current = false;
			read.current?.abort();
			start.current?.abort();
		};
	}, [recheck]);
	const loadTimeline = useCallback(async () => {
		timelineRead.current?.abort();
		const controller = new AbortController();
		timelineRead.current = controller;
		try {
			const response = await fetch("/api/flows-pilot/timeline", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ workspace, issueId }),
				signal: controller.signal,
			});
			if (controller.signal.aborted) return;
			if (response.status === 401 || response.status === 403 || response.status === 404) {
				setTimeline(null);
				setTimelineFailed(false);
				return;
			}
			if (!response.ok) throw new Error();
			const view: FlowsTimeline = await response.json();
			if (controller.signal.aborted) return;
			setTimeline(view);
			setTimelineFailed(false);
		} catch {
			if (!controller.signal.aborted) setTimelineFailed(true);
		}
	}, [workspace, issueId]);
	useEffect(() => {
		void loadTimeline();
		return () => timelineRead.current?.abort();
	}, [loadTimeline]);
	async function decide(decision: "approve" | "reject") {
		if (!state || !decisionAllowed.current || busy || reading || blocked) return;
		decisionAllowed.current = false;
		setReady(false);
		const controller = new AbortController();
		start.current = controller;
		setBusy(true);
		try {
			const response = await fetch("/api/flows-pilot/start", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					workspace,
					issueId,
					approvalId: state.review.approval_id,
					revision: state.review.revision,
					decision,
				}),
				signal: controller.signal,
			});
			if (controller.signal.aborted) return;
			if (response.status === 409) {
				setBlocked(true);
				setMessage("Review changed. Recheck it before deciding.");
				return;
			}
			if (response.status === 403) {
				setBlocked(true);
				setMessage("You no longer have permission to decide.");
				return;
			}
			if (!response.ok) throw new Error();
			const data = (await response.json()) as { url: string };
			if (controller.signal.aborted) return;
			const target = new URL(data.url);
			if (
				target.origin !== "https://growth-staging.gateweave.com" ||
				target.pathname !== "/oauth/authorize"
			)
				throw new Error();
			window.location.assign(target.href);
		} catch {
			if (controller.signal.aborted) return;
			setBlocked(true);
			setMessage("Decision could not start. Recheck the review.");
		} finally {
			if (!controller.signal.aborted) setBusy(false);
		}
	}
	if (!available && !timeline?.linked && !timelineFailed) return null;
	const indicator = new URLSearchParams(window.location.search).get("flows");
	const result = ["approved", "rejected", "stale", "denied", "uncertain"].includes(indicator ?? "")
		? indicator
		: null;
	const item = state?.review;
	const actionable = item?.outcome === "pending" && !item.consumed && item.expires_at > Date.now();
	return (
		<section
			aria-label={available ? "Flows review" : "Flows timeline"}
			className="min-w-0 space-y-2 rounded-md border p-3 text-sm"
		>
			<h2 className="font-medium">{available ? "Flows review" : "Flows timeline"}</h2>
			{timeline?.linked && (
				<div className="space-y-1">
					<p>Release linked</p>
					{timeline.earlier && <p>Showing the latest 32 reports.</p>}
					{timeline.transitions.length > 0 && (
						<ol aria-label="Growth reports" className="list-disc pl-4">
							{timeline.transitions.map(({ sequence, state }) => (
								<li key={sequence}>{`Growth reported ${state}`}</li>
							))}
						</ol>
					)}
				</div>
			)}
			{result && <p role="status">Decision return: {result}. Recheck the current review.</p>}
			{message && <p role="status">{message}</p>}
			{timelineFailed && <p role="status">Timeline unavailable. Recheck to try again.</p>}
			{item && (
				<div className="min-w-0 space-y-1 break-words">
					<p>
						Destination: {item.destination.channel} · {item.destination.account}
					</p>
					<p className="whitespace-pre-wrap">Draft: {item.text}</p>
					<p>Media digest: {item.media_digest}</p>
					<p className="whitespace-pre-wrap">Source evidence: {item.source_evidence}</p>
					<p>Policy revision: {item.policy_revision}</p>
					<p>
						Status: {item.outcome}
						{item.consumed ? " (consumed)" : ""}
					</p>
					<p>Expires: {new Date(item.expires_at).toLocaleString(UI_LOCALE)}</p>
				</div>
			)}
			<div className="flex flex-wrap gap-2">
				<Button
					variant="outline"
					size="sm"
					disabled={busy}
					onClick={() => {
						void loadTimeline();
						if (available) void recheck(true);
					}}
				>
					Recheck
				</Button>
				{state?.canDecide && actionable && ready && !reading && !busy && !blocked && (
					<>
						<Button size="sm" disabled={busy} onClick={() => void decide("approve")}>
							Approve
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={busy}
							onClick={() => void decide("reject")}
						>
							Reject
						</Button>
					</>
				)}
			</div>
		</section>
	);
}
