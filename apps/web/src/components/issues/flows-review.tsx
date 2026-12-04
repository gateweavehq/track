import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "#/components/ui/button";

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
			current.current++;
			decisionAllowed.current = false;
			read.current?.abort();
			start.current?.abort();
		};
	}, [recheck]);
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
	if (!available) return null;
	const indicator = new URLSearchParams(window.location.search).get("flows");
	const result = ["approved", "rejected", "stale", "denied", "uncertain"].includes(indicator ?? "")
		? indicator
		: null;
	const item = state?.review;
	const actionable = item?.outcome === "pending" && !item.consumed && item.expires_at > Date.now();
	return (
		<section aria-label="Flows review" className="min-w-0 space-y-2 rounded-md border p-3 text-sm">
			<h2 className="font-medium">Flows review</h2>
			{result && <p role="status">Decision return: {result}. Recheck the current review.</p>}
			{message && <p role="status">{message}</p>}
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
					<p>Expires: {new Date(item.expires_at).toLocaleString()}</p>
				</div>
			)}
			<div className="flex flex-wrap gap-2">
				<Button variant="outline" size="sm" disabled={busy} onClick={() => void recheck(true)}>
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
