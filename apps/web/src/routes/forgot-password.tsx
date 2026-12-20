import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { type FormEvent, useRef, useState } from "react";
import { z } from "zod";
import { AuthPage } from "#/components/auth-page";
import { LiveButton } from "#/components/live-button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { authClient } from "#/lib/auth-client";
import { getAuthOptions } from "#/lib/session";
import { useDocumentTitle } from "#/lib/title";

// Keep addresses entered at sign-in out of the request URL and referrer.
declare module "@tanstack/react-router" {
	interface HistoryState {
		recoveryEmail?: string;
	}
}

export const Route = createFileRoute("/forgot-password")({
	validateSearch: z.object({ email: z.string().optional().catch(undefined) }),
	loader: () => getAuthOptions(),
	component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
	const options = Route.useLoaderData();
	const search = Route.useSearch();
	const recoveryEmail = useLocation({ select: (location) => location.state.recoveryEmail });
	const [sentTo, setSentTo] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const inFlight = useRef(false);
	useDocumentTitle("Reset your Track password");

	async function onSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (inFlight.current) return;
		const email = String(new FormData(event.currentTarget).get("email")).trim();
		inFlight.current = true;
		setPending(true);
		setError(null);
		try {
			const result = await authClient.requestPasswordReset({
				email,
				redirectTo: "/reset-password",
			});
			if (result.error) {
				setError(result.error.message ?? "Could not request a reset link. Try again.");
				return;
			}
			setSentTo(email);
		} catch {
			setError("Could not request a reset link. Check your connection and try again.");
		} finally {
			inFlight.current = false;
			setPending(false);
		}
	}

	if (!options.email) {
		return (
			<AuthPage
				legal={options.legal}
				title="Reset your Track password"
				description="This server does not send email, so it cannot send you a reset link. Ask whoever runs it to help."
			>
				<BackToSignIn />
			</AuthPage>
		);
	}

	if (sentTo) {
		return (
			<AuthPage
				legal={options.legal}
				title="Check your email"
				description={
					<>
						If <span className="break-all text-foreground">{sentTo}</span> belongs to a Track
						account, look for “Reset your Gateweave Track password”. The link works once for one
						hour.
					</>
				}
			>
				<div className="space-y-2 text-center text-sm text-muted-foreground">
					<p>Check your spam folder and the address you used for Track.</p>
					<button
						type="button"
						className="font-medium text-foreground underline underline-offset-4"
						onClick={() => setSentTo(null)}
					>
						Try another address
					</button>
				</div>
				<BackToSignIn />
			</AuthPage>
		);
	}

	return (
		<AuthPage
			legal={options.legal}
			title="Reset your Track password"
			description="Enter the email address you use for Gateweave Track. This changes only your Track password."
		>
			<form method="post" onSubmit={onSubmit} className="space-y-4" aria-busy={pending}>
				<div className="space-y-2">
					<Label htmlFor="email">Email</Label>
					<Input
						id="email"
						name="email"
						type="email"
						autoComplete="email"
						defaultValue={recoveryEmail ?? search.email}
						autoFocus
						required
					/>
				</div>
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				<LiveButton type="submit" className="w-full" disabled={pending}>
					{pending ? "Requesting link…" : "Send reset link"}
				</LiveButton>
			</form>
			<BackToSignIn />
		</AuthPage>
	);
}

function BackToSignIn() {
	return (
		<p className="text-center text-sm text-muted-foreground">
			<Link to="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
				Back to sign in
			</Link>
		</p>
	);
}
