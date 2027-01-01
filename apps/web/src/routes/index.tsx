import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { LegalLinks } from "#/components/legal-links";
import { PendingInvitations } from "#/components/pending-invitations";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { VerifyEmailButton } from "#/components/verify-email";
import { authClient } from "#/lib/auth-client";
import { localZone } from "#/lib/cycles";
import { confirmationLinkFailure } from "#/lib/link-failure";
import { loadFresh } from "#/lib/load-fresh";
import { lastWorkspace, withOfflineFallback } from "#/lib/offline";
import { clearPendingInvitations } from "#/lib/pending-invitation";
import { forgetEverything } from "#/lib/replica";
import { homeSearch } from "#/lib/route-search";
import { getHome } from "#/lib/session";
import { createWorkspaceRefusal, slugify, slugProblem } from "#/lib/slug";
import { startGuidedTeam } from "#/lib/workspace";

export const Route = createFileRoute("/")({
	validateSearch: homeSearch,
	beforeLoad: async () => {
		const { session, sandbox, legal, email } = await withOfflineFallback(
			() => getHome(),
			() => {
				// An installed app starts here. Without a connection, open the workspace used last.
				const last = lastWorkspace();
				if (last) throw redirect({ to: "/$workspace", params: { workspace: last } });
				return undefined;
			},
		);
		if (!session) throw redirect({ to: "/login" });
		if (sandbox) throw redirect({ to: "/$workspace", params: { workspace: sandbox } });
		return { session, legal, email };
	},
	component: WorkspacesPage,
});

function WorkspacesPage() {
	const { session, legal, email } = Route.useRouteContext();
	const { error: linkError } = Route.useSearch();
	const linkFailure = confirmationLinkFailure(linkError, session.user.emailVerified);
	const router = useRouter();
	const workspaces = authClient.useListOrganizations();

	return (
		<main className="mx-auto max-w-lg space-y-10 p-6 pt-24">
			<header className="flex items-center justify-between">
				<div>
					<h1 className="text-xl font-semibold tracking-tight">Workspaces</h1>
					<p className="text-sm text-muted-foreground">Signed in as {session.user.email}</p>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					<Button variant="ghost" size="sm" asChild>
						<Link to="/settings/account">Account</Link>
					</Button>
					<Button
						variant="ghost"
						size="sm"
						onClick={async () => {
							// A sign-out that failed leaves the session on this device: say so, and stay.
							const result = await authClient.signOut();
							if (result.error) {
								toast.error("Could not sign out", { description: result.error.message });
								return;
							}
							clearPendingInvitations();
							// Workspace replicas are cached per user; leave nothing behind on a shared device.
							await forgetEverything();
							// A full load, so nothing the router kept for this person shows to the next one.
							loadFresh("/login");
						}}
					>
						Sign out
					</Button>
				</div>
			</header>

			{linkFailure ? (
				<section role="status" className="space-y-3 rounded-lg border p-4">
					<p className="text-sm">{linkFailure}</p>
					{session.user.emailVerified ? null : (
						<VerifyEmailButton email={session.user.email} callbackURL="/" size="sm" />
					)}
				</section>
			) : null}

			<PendingInvitations user={session.user} />

			<section className="space-y-2">
				{workspaces.isPending ? (
					<p className="text-sm text-muted-foreground">Loading…</p>
				) : workspaces.data?.length ? (
					<ul className="divide-y rounded-lg border">
						{workspaces.data.map((workspace) => (
							<li key={workspace.id}>
								<Link
									to="/$workspace"
									params={{ workspace: workspace.slug }}
									className="flex items-center justify-between px-4 py-3 text-sm hover:bg-accent"
								>
									<span className="font-medium">{workspace.name}</span>
									<span className="text-muted-foreground">/{workspace.slug}</span>
								</Link>
							</li>
						))}
					</ul>
				) : (
					<div className="space-y-2 text-sm text-muted-foreground">
						<p>
							You are not in any workspace yet. If someone invited you, open the link they sent.
						</p>
						{session.user.emailVerified || linkFailure || !email ? null : (
							<>
								<p>Invitations to {session.user.email} show here once you confirm the address.</p>
								<VerifyEmailButton email={session.user.email} callbackURL="/" size="sm" />
							</>
						)}
					</div>
				)}
			</section>

			<CreateWorkspace />

			<LegalLinks links={legal} />
		</main>
	);
}

function CreateWorkspace() {
	const router = useRouter();
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [slugEdited, setSlugEdited] = useState(false);
	const [guided, setGuided] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const effectiveSlug = slugEdited ? slug : slugify(name);

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		const problem = slugProblem(effectiveSlug);
		if (problem) {
			setError(problem);
			return;
		}
		setPending(true);
		const result = await authClient.organization.create({ name, slug: effectiveSlug });
		if (result.error) {
			setPending(false);
			setError(createWorkspaceRefusal(result.error));
			return;
		}
		if (guided) {
			// The workspace exists either way. Without its guided team it opens on "Create your first
			// team", which offers the guided start again.
			const started = await startGuidedTeam({
				data: { slug: effectiveSlug, timeZone: localZone() },
			}).catch((cause: unknown) => ({
				ok: false as const,
				message: String(cause),
			}));
			if (!started.ok) console.warn("Guided start failed:", started.message);
		}
		setPending(false);
		await router.navigate({ to: "/$workspace", params: { workspace: effectiveSlug } });
	}

	return (
		<form onSubmit={onSubmit} className="space-y-4 rounded-lg border p-4">
			<h2 className="text-sm font-medium">New workspace</h2>
			<div className="space-y-2">
				<Label htmlFor="workspace-name">Name</Label>
				<Input
					id="workspace-name"
					value={name}
					onChange={(event) => setName(event.target.value)}
					placeholder="Acme Inc."
					required
				/>
			</div>
			<div className="space-y-2">
				<Label htmlFor="workspace-slug">URL</Label>
				<Input
					id="workspace-slug"
					value={effectiveSlug}
					onChange={(event) => {
						setSlugEdited(true);
						setSlug(event.target.value);
					}}
					placeholder="acme"
					required
					aria-describedby={name.trim() && !effectiveSlug ? "workspace-slug-latin" : undefined}
				/>
				{name.trim() && !effectiveSlug ? (
					<p id="workspace-slug-latin" className="text-xs text-muted-foreground">
						The address needs Latin letters or digits: type one here.
					</p>
				) : null}
			</div>
			<div className="flex items-start gap-2">
				<Checkbox
					id="workspace-guided"
					checked={guided}
					onCheckedChange={(checked) => setGuided(checked === true)}
					className="mt-0.5"
				/>
				<Label htmlFor="workspace-guided" className="text-sm font-normal leading-snug">
					Start with a team and a few issues that show you around
				</Label>
			</div>
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			<Button type="submit" disabled={pending || !name}>
				Create workspace
			</Button>
		</form>
	);
}
