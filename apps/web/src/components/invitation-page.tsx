import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { LegalLinks } from "#/components/legal-links";
import { LiveButton } from "#/components/live-button";
import { Button } from "#/components/ui/button";
import { VerifyEmailButton } from "#/components/verify-email";
import { authClient } from "#/lib/auth-client";
import { formatRelative } from "#/lib/dates";
import type { LegalLinks as LegalLinksType } from "#/lib/legal";
import { forgetEverything } from "#/lib/replica";
import { useDocumentTitle } from "#/lib/title";
import type { InvitationPreview } from "#/server/workspaces";

export interface InvitationPreviewResult {
	invitation: InvitationPreview | null;
	/** Whether it ended because its sender may not invite any more. */
	inviterGone: boolean;
	viewer: { email: string; emailVerified: boolean } | null;
	verificationRequired: boolean;
}

export function InvitationResult({
	invitationId,
	preview,
	legal,
	linkError,
	returnTo,
	handoffFailed = false,
	onFinished,
}: {
	invitationId: string;
	preview: InvitationPreviewResult;
	legal: LegalLinksType | undefined;
	linkError?: string | undefined;
	returnTo: string;
	handoffFailed?: boolean;
	onFinished?: () => void;
}) {
	const { invitation, viewer, verificationRequired } = preview;
	useDocumentTitle(invitation ? `Join ${invitation.workspaceName}` : "Invitation");

	if (!invitation) {
		return (
			<InvitationCard legal={legal} title="This invitation is no longer valid">
				<p className="text-sm text-muted-foreground">
					{preview.inviterGone
						? "The person who invited you can no longer invite people to this workspace. Ask someone there for a new invitation."
						: "It may have expired, been revoked or already been used. Ask whoever invited you for a new link."}
				</p>
				<Button asChild variant="outline" className="w-full">
					<Link to="/">Go to Gateweave Track</Link>
				</Button>
			</InvitationCard>
		);
	}
	return (
		<ValidInvitation
			invitationId={invitationId}
			invitation={invitation}
			viewer={viewer}
			verificationRequired={verificationRequired}
			legal={legal}
			linkError={linkError}
			returnTo={returnTo}
			handoffFailed={handoffFailed}
			onFinished={onFinished}
		/>
	);
}

function ValidInvitation({
	invitationId,
	invitation,
	viewer,
	verificationRequired,
	legal,
	linkError,
	returnTo,
	handoffFailed,
	onFinished,
}: {
	invitationId: string;
	invitation: InvitationPreview;
	viewer: { email: string; emailVerified: boolean } | null;
	verificationRequired: boolean;
	legal: LegalLinksType | undefined;
	linkError?: string | undefined;
	returnTo: string;
	handoffFailed: boolean;
	onFinished?: () => void;
}) {
	const router = useRouter();
	const [pending, setPending] = useState(false);
	const title = `Join ${invitation.workspaceName}`;
	const role = invitation.role === "admin" ? "an admin" : `a ${invitation.role}`;
	const intro = (
		<p className="text-sm text-muted-foreground">
			{invitation.inviterName} invited <span className="text-foreground">{invitation.email}</span>{" "}
			to join as {role}. The invitation expires {formatRelative(invitation.expiresAt)}.
		</p>
	);

	const handoffWarning = handoffFailed ? (
		<p className="text-sm text-amber-700 dark:text-amber-400">
			This browser could not keep the invitation for sign-in or verification. Open your invitation
			link again in this browser if you leave this page.
		</p>
	) : null;

	async function switchAccount() {
		setPending(true);
		try {
			const result = await authClient.signOut();
			if (result.error) {
				toast.error("Could not switch account", { description: result.error.message });
				return;
			}
			// Replicas are cached per user; leave nothing behind for the next account.
			await forgetEverything();
			await router.invalidate();
			await router.navigate({
				to: "/login",
				search: { redirect: returnTo, email: invitation.email },
			});
		} catch {
			toast.error("Could not switch account", {
				description: "Check your connection and try again.",
			});
		} finally {
			setPending(false);
		}
	}

	if (!viewer) {
		return (
			<InvitationCard legal={legal} title={title}>
				{intro}
				{handoffWarning}
				<div className="space-y-2">
					<Button asChild className="w-full">
						<Link
							to="/login"
							search={{ redirect: returnTo, email: invitation.email, mode: "sign-up" }}
						>
							Create an account
						</Link>
					</Button>
					<Button asChild variant="outline" className="w-full">
						<Link to="/login" search={{ redirect: returnTo, email: invitation.email }}>
							Sign in
						</Link>
					</Button>
				</div>
			</InvitationCard>
		);
	}

	if (viewer.email.toLowerCase() !== invitation.email.toLowerCase()) {
		return (
			<InvitationCard legal={legal} title={title}>
				{intro}
				{handoffWarning}
				<p className="text-sm">
					You are signed in as <span className="font-medium">{viewer.email}</span>. Sign in with{" "}
					{invitation.email} to accept.
				</p>
				<LiveButton className="w-full" onClick={switchAccount} disabled={pending}>
					Switch account
				</LiveButton>
			</InvitationCard>
		);
	}

	if (verificationRequired && !viewer.emailVerified) {
		return (
			<InvitationCard legal={legal} title={title}>
				{intro}
				{handoffWarning}
				<p className="text-sm">
					{linkError ? "That link has expired or was already used. " : ""}
					To join, confirm that {invitation.email} is yours. We email it a link that brings you back
					here.
				</p>
				<VerifyEmailButton email={viewer.email} callbackURL={returnTo} className="w-full" />
			</InvitationCard>
		);
	}

	return (
		<InvitationCard legal={legal} title={title}>
			{intro}
			<InvitationActions
				invitationId={invitationId}
				workspace={{ name: invitation.workspaceName, slug: invitation.workspaceSlug }}
				onFinished={onFinished}
			/>
		</InvitationCard>
	);
}

export function InvitationActions({
	invitationId,
	workspace,
	onFinished,
}: {
	invitationId: string;
	workspace: { slug: string; name: string } | { id: string };
	onFinished?: (() => void) | undefined;
}) {
	const router = useRouter();
	const [pending, setPending] = useState(false);
	const linked = "slug" in workspace;

	async function accept() {
		setPending(true);
		let joined = false;
		try {
			const result = await authClient.organization.acceptInvitation({ invitationId });
			if (result.error) {
				toast.error("Could not join", { description: result.error.message });
				return;
			}
			joined = true;
			onFinished?.();
			// The personal invitation list gives an organization id, but only members can list slugs.
			const slug = linked
				? workspace.slug
				: (await authClient.organization.list()).data?.find((org) => org.id === workspace.id)?.slug;
			if (slug) await router.navigate({ to: "/$workspace", params: { workspace: slug } });
			else toast.error("You joined. Reload to see your workspaces.");
		} catch {
			if (joined) toast.error("You joined. Reload to see your workspaces.");
			else toast.error("Could not join", { description: "Check your connection and try again." });
		} finally {
			setPending(false);
		}
	}

	async function decline() {
		setPending(true);
		try {
			const result = await authClient.organization.rejectInvitation({ invitationId });
			if (result.error) {
				toast.error("Could not decline", { description: result.error.message });
				return;
			}
			onFinished?.();
			toast.success("Invitation declined");
			if (linked) await router.navigate({ to: "/" });
		} catch {
			toast.error("Could not decline", { description: "Check your connection and try again." });
		} finally {
			setPending(false);
		}
	}

	return (
		<div className={linked ? "space-y-2" : "flex gap-1"}>
			<LiveButton className={linked ? "w-full" : ""} onClick={accept} disabled={pending}>
				{linked ? `Join ${workspace.name}` : "Accept"}
			</LiveButton>
			<LiveButton
				variant="ghost"
				className={linked ? "w-full" : ""}
				onClick={decline}
				disabled={pending}
			>
				Decline
			</LiveButton>
		</div>
	);
}

export function InvitationCard({
	title,
	legal,
	children,
}: {
	title: string;
	legal: LegalLinksType | undefined;
	children: ReactNode;
}) {
	return (
		<main className="flex min-h-svh items-center justify-center p-6">
			<div className="w-full max-w-sm space-y-6">
				<h1 className="text-xl font-semibold tracking-tight">{title}</h1>
				{children}
				<LegalLinks links={legal} />
			</div>
		</main>
	);
}
