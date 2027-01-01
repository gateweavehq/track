import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { DeploymentContact } from "#/components/legal-links";
import { Button } from "#/components/ui/button";
import { Notice } from "#/components/workspace/notice";
import { referenceIn } from "#/lib/error-reference";
import { isUnreachable } from "#/lib/offline";
import { isMissingFile, reloadOnce } from "#/lib/stale-page";

/**
 * What a page shows when it fails to load, with a retry. Being offline gets an explanation.
 * Anything else gets no more than that it failed, never the error's own message: it comes from
 * the server, and what failed there may have put anything in it, as a failed database query once
 * put its statement and values (TRK-143). A reference, if the failure has one, is shown so that
 * whoever runs the server can find it in the log.
 *
 * A file of the page that is gone, as after a release, takes loading the document again: once by
 * itself, then when asked.
 */
export function RouteError({ error }: ErrorComponentProps) {
	const router = useRouter();
	const missingFile = isMissingFile(error);
	useEffect(() => {
		if (missingFile) reloadOnce();
	}, [missingFile]);
	const retry = (
		<Button
			variant="outline"
			onClick={() => (missingFile ? window.location.reload() : void router.invalidate())}
		>
			Try again
		</Button>
	);
	// A browser words a missing file like a lost connection, so this asks whether it is online.
	if (isUnreachable(error) && (!missingFile || navigator.onLine === false)) {
		return (
			<Notice title="You're offline" action={retry}>
				This page needs a connection. Workspaces you have opened on this device open without one.
			</Notice>
		);
	}
	const reference = referenceIn(error);
	return (
		<Notice title="Something went wrong" action={retry}>
			This page could not be loaded.
			{reference && (
				<>
					{" "}
					If it keeps happening, whoever runs this server can find it in the log under the reference{" "}
					<code>{reference}</code>.
				</>
			)}
			<DeploymentContact />
		</Notice>
	);
}
