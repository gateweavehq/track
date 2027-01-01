import { createBrowserSyncClient, type SyncClient } from "@gateweave/track-sync-client";
import { SyncProvider } from "@gateweave/track-sync-client/react";
import { createFileRoute, Link, notFound, Outlet, redirect } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import { WorkspaceActionsProvider } from "#/components/workspace/actions";
import { AppShell } from "#/components/workspace/app-shell";
import { WorkspaceProvider } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { SyncGate } from "#/components/workspace/sync-status";
import { keepRefusedComment } from "#/lib/drafts";
import { issueKey } from "#/lib/issues";
import { changeName, rejectionReporter } from "#/lib/mutations";
import {
	forgetAllWorkspaces,
	forgetKnownWorkspace,
	knownWorkspace,
	rememberWorkspace,
	withOfflineFallback,
} from "#/lib/offline";
import { forgetWorkspace, replicaKey } from "#/lib/replica";
import { isMissingWorkspacePath } from "#/lib/slug";
import { MARK_LOCAL_COPY_LOADED, MARK_SERVER_CHECKED, markOnce } from "#/lib/timing";
import { getWorkspace } from "#/lib/workspace";

// The workspace app runs entirely on the sync client: data comes from IndexedDB first, edits
// apply instantly, and changes stream in live. There is nothing useful to render on the server.
//
// Without a connection, a workspace this device already holds opens from its copy. Nothing is
// exposed that is not on the device already, and the server checks the session and membership
// again as soon as the sync client reconnects.
export const Route = createFileRoute("/$workspace")({
	// Only invalid names can be rejected without looking up a workspace.
	ssr: ({ params }) =>
		params.status === "success" && isMissingWorkspacePath(params.value.workspace),
	beforeLoad: ({ params }) => {
		if (isMissingWorkspacePath(params.workspace)) throw notFound({ routeId: "__root__" });
	},
	// One server round trip decides the page: getWorkspace resolves the session once and
	// says signed-out, no-access or the workspace itself. It used to be two serial calls,
	// because the loader only starts once beforeLoad has finished - the session alone first,
	// then the same session resolved again inside the workspace read.
	loader: async ({ location, params }) => {
		const entry = await withOfflineFallback(
			() => getWorkspace({ data: params.workspace }),
			() => knownWorkspace(params.workspace),
		);
		if (entry && "signedOut" in entry) {
			// Nobody is signed in: the workspaces this device remembers no longer open offline. The
			// device copy and its unsent edits stay for the same person's next sign-in.
			forgetAllWorkspaces();
			throw redirect({ to: "/login", search: { redirect: location.href } });
		}
		if (!entry) {
			// The server says no: drop what this device kept under that address.
			const known = knownWorkspace(params.workspace);
			if (known) await forgetWorkspace(known.userId, known.id).catch(() => {});
			forgetKnownWorkspace({ slug: params.workspace });
			throw notFound();
		}
		rememberWorkspace(params.workspace, entry);
		// Opening from the local copy waits for these checks, so the perf budgets time them apart.
		markOnce(MARK_SERVER_CHECKED);
		return entry;
	},
	component: WorkspaceLayout,
	notFoundComponent: WorkspaceNotFound,
});

function WorkspaceLayout() {
	const { workspace: slug } = Route.useParams();
	const workspace = Route.useLoaderData();
	const storageKey = replicaKey(workspace.userId, workspace.id);
	const current = useWorkspaceClient(slug, workspace.id, workspace.userId);
	if (!current || current.slug !== slug || current.storageKey !== storageKey) return null;

	return (
		<WorkspaceProvider workspace={{ ...workspace, slug }}>
			<SyncProvider client={current.client}>
				<WorkspaceActionsProvider>
					<AppShell>
						<SyncGate storageKey={storageKey}>
							<Outlet />
						</SyncGate>
					</AppShell>
				</WorkspaceActionsProvider>
			</SyncProvider>
		</WorkspaceProvider>
	);
}

// A missing workspace and one the user may not see look the same, on purpose: the response must
// not reveal which slugs exist.
function WorkspaceNotFound() {
	return (
		<main className="grid min-h-svh place-items-center">
			<Notice
				title="Workspace not found"
				action={
					<Button asChild variant="outline">
						<Link to="/">Your workspaces</Link>
					</Button>
				}
			>
				It doesn't exist, or your account doesn't have access to it. If someone invited you, open
				the link they sent.
			</Notice>
		</main>
	);
}

/**
 * Whether this person, still signed in, is no longer a member. Their connection says so as well, and
 * a tab they are leaving from may be on its way out with something to say, so it should not reload.
 */
async function lostWorkspace(slug: string): Promise<boolean> {
	try {
		const entry = await getWorkspace({ data: slug });
		// null means the session is still valid but the membership is gone; the signed-out
		// sentinel proves nothing about membership, as before.
		return entry === null;
	} catch {
		return false;
	}
}

function useWorkspaceClient(slug: string, workspaceId: string, userId: string) {
	const [current, setCurrent] = useState<{
		client: SyncClient;
		slug: string;
		storageKey: string;
	} | null>(null);
	useEffect(() => {
		// Refusals no one waits for, such as changes queued offline before a reload, arrive together
		// when the tab reconnects: they are summed up, naming the issues they would have changed.
		const report = rejectionReporter((error) => {
			const state = next.getState();
			return changeName(error.mutation, (id) => {
				const issue = state.issues.get(id);
				return issue && issueKey(state.teams.get(issue.teamId), issue);
			});
		});
		const next = createBrowserSyncClient({
			workspace: slug,
			storageKey: replicaKey(userId, workspaceId),
			userId,
			onReject: (error) => report(keepRefusedComment(userId, error)),
			onStoredLoaded: () => markOnce(MARK_LOCAL_COPY_LOADED),
			// Another tab deleted this device's copy, and this one cannot go on from memory: tabs opened
			// after it would read an empty database and wait for it. Reloading lets go of what it holds,
			// and of the lock, and finds out where it belongs now.
			onDeleted: () => {
				void lostWorkspace(slug).then((lost) => {
					if (!lost) window.location.reload();
				});
			},
		});
		// Access is gone: the user was removed, or the workspace deleted.
		const unsubscribe = next.subscribeStatus(() => {
			if (next.getStatus().connection !== "forbidden") return;
			void next.close().then(() => forgetWorkspace(userId, workspaceId));
		});
		setCurrent({ client: next, slug, storageKey: replicaKey(userId, workspaceId) });
		return () => {
			unsubscribe();
			void next.close();
		};
	}, [slug, workspaceId, userId]);
	return current;
}
