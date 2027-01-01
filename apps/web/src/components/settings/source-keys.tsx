import { useState } from "react";
import { Button } from "#/components/ui/button";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import type { Run } from "./source-form";

export type SourceKey = { id: string; start: string; sourceId: string };

/** A source's keys. Revoking one asks first: it cannot be brought back. */
export function KeyList({ keys, run }: { keys: SourceKey[]; run: Run }) {
	const [revoking, setRevoking] = useState<SourceKey | null>(null);
	return (
		<>
			<ul>
				{keys.map((key) => (
					<li key={key.id} className="flex items-center gap-3">
						<code>{key.start}…</code>
						<Button variant="ghost" onClick={() => setRevoking(key)}>
							Revoke
						</Button>
					</li>
				))}
			</ul>
			{revoking && (
				<ConfirmDialog
					title={`Revoke key ${revoking.start}…?`}
					confirmLabel="Revoke"
					onConfirm={async () => {
						await run({ kind: "revokeKey", id: revoking.sourceId, keyId: revoking.id });
					}}
					onClose={() => setRevoking(null)}
				>
					It stops working at once and cannot be brought back.
				</ConfirmDialog>
			)}
		</>
	);
}
