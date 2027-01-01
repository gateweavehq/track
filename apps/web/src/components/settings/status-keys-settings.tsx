/**
 * The status keys of the workspace (AGT-363): what an outside program posts its board with.
 * A key is shown whole once, when it is made; only its start survives, so removing one is how
 * a leaked key ends.
 */
import { useEffect, useId, useState } from "react";
import { Button } from "#/components/ui/button";
import {
	getStatusKeys,
	mintStatusKey,
	removeStatusKey,
	type StatusKeyRow,
} from "#/lib/status-boards";

export function StatusKeysSettings({ workspace }: { workspace: string }) {
	const [keys, setKeys] = useState<StatusKeyRow[] | null>(null);
	const [fresh, setFresh] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const copyId = useId();

	const ask = async () => {
		const answer = await getStatusKeys({ data: { workspace } });
		setKeys(answer ?? []);
	};
	useEffect(() => {
		void ask();
		// oxlint-disable-next-line react-hooks/exhaustive-deps -- once, on the workspace alone.
	}, [workspace]);

	const mint = async () => {
		setBusy(true);
		try {
			const made = await mintStatusKey({ data: { workspace } });
			if (made) setFresh(made.secret);
			await ask();
		} finally {
			setBusy(false);
		}
	};

	return (
		<section aria-labelledby="status-keys-heading" className="space-y-4">
			<div className="space-y-1">
				<h2 id="status-keys-heading" className="text-base font-semibold">
					Status keys
				</h2>
				<p className="text-sm text-muted-foreground">
					An outside program posts what it is doing to the overview with one of these keys:
					<code className="mx-1 rounded bg-muted px-1 text-xs">
						curl -X POST https://track.gateweave.com/api/v1/status-boards/&lt;board&gt; -H
						&quot;Authorization: Bearer &lt;key&gt;&quot; -d &#123;&quot;title&quot;:
						&quot;Nightly&quot;, &quot;asOf&quot;: 0, &quot;sections&quot;: []&#125;
					</code>
					A key writes every board of this workspace and nothing else. It shows whole once, when it
					is made; if one leaks, remove it here and make another.
				</p>
			</div>
			{fresh && (
				<div className="space-y-2 rounded-lg border border-amber-500/50 p-3">
					<p className="text-sm">The new key, shown once — copy it now. It is never shown again.</p>
					<div className="flex flex-wrap items-center gap-2">
						<code id={copyId} className="break-all rounded bg-muted px-2 py-1 text-xs">
							{fresh}
						</code>
						<Button
							variant="outline"
							size="sm"
							onClick={async () => {
								await navigator.clipboard.writeText(fresh);
							}}
							aria-describedby={copyId}
						>
							Copy
						</Button>
						<Button variant="ghost" size="sm" onClick={() => setFresh(null)}>
							Done
						</Button>
					</div>
				</div>
			)}
			<ul className="divide-y rounded-lg border">
				{(keys ?? []).map((key) => (
					<li key={key.id} className="flex items-center gap-3 px-3 py-2 text-sm">
						<code className="min-w-0 flex-1 truncate font-mono text-xs">{key.start}…</code>
						<Button
							variant="ghost"
							size="sm"
							onClick={async () => {
								await removeStatusKey({ data: { workspace, id: key.id } });
								await ask();
							}}
						>
							Remove
						</Button>
					</li>
				))}
				{keys !== null && keys.length === 0 && (
					<li className="px-3 py-2 text-muted-foreground text-sm">No keys yet.</li>
				)}
			</ul>
			<Button onClick={mint} disabled={busy || (keys !== null && keys.length >= 8)}>
				New key
			</Button>
			{keys !== null && keys.length >= 8 && (
				<p className="text-muted-foreground text-sm">
					The workspace holds the most keys it can; remove one first.
				</p>
			)}
		</section>
	);
}
