import { createFileRoute, defaultParseSearch, Link } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { z } from "zod";
import { AuthPage } from "#/components/auth-page";
import { LiveButton } from "#/components/live-button";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { authClient } from "#/lib/auth-client";
import { getLegalLinks } from "#/lib/session";
import { useDocumentTitle } from "#/lib/title";

// Old emailed links went through Better Auth with the token in the query; new ones carry it after
// the #, which a browser sends to nobody. The error is from a link Better Auth already checked.
const resetSearch = z.object({
	token: z.string().optional().catch(undefined),
	error: z.string().optional().catch(undefined),
});

type ResetOutcome =
	| { status: "pending" | "done" | "expired" }
	| { status: "error"; message: string };

export const Route = createFileRoute("/reset-password")({
	validateSearch: resetSearch,
	// The token is in this page's URL, so it must not travel on as a referrer.
	head: () => ({ meta: [{ name: "referrer", content: "no-referrer" }] }),
	loader: () => getLegalLinks(),
	component: ResetPasswordPage,
});

function ResetPasswordPage() {
	const { token: emailed, error: linkError } = Route.useSearch();
	const legal = Route.useLoaderData();
	// Only the browser can read the fragment, so until this has run there is nothing to say.
	const [passedOn, setPassedOn] = useState<string | null | undefined>(undefined);
	const token = passedOn ?? emailed;
	// Each link keeps its own result for the life of this page, including on back navigation.
	const [outcomes, setOutcomes] = useState(() => new Map<string, ResetOutcome>());
	const shown = token ? outcomes.get(token) : undefined;
	useDocumentTitle("Choose a new password");

	useEffect(() => {
		const readFragment = () => setPassedOn(window.location.hash.slice(1) || null);
		readFragment();
		window.addEventListener("hashchange", readFragment);
		return () => window.removeEventListener("hashchange", readFragment);
	}, []);

	async function onSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		// History can change the fragment without notifying the listener.
		const { hash, search } = window.location;
		const fragment = hash.slice(1) || null;
		const submittedToken = fragment ?? resetSearch.parse(defaultParseSearch(search)).token;
		if (!submittedToken) return;
		setPassedOn(fragment);
		const form = new FormData(event.currentTarget);
		const password = String(form.get("password"));
		if (password !== String(form.get("confirm"))) {
			setOutcomes((current) =>
				new Map(current).set(submittedToken, {
					status: "error",
					message: "The passwords do not match",
				}),
			);
			return;
		}
		const attempt: ResetOutcome = { status: "pending" };
		setOutcomes((current) => new Map(current).set(submittedToken, attempt));
		const result = await authClient.resetPassword({ newPassword: password, token: submittedToken });
		let next: ResetOutcome = { status: "done" };
		if (result.error) {
			next =
				result.error.code === "INVALID_TOKEN"
					? { status: "expired" }
					: { status: "error", message: result.error.message ?? "Something went wrong" };
		}
		setOutcomes((current) =>
			current.get(submittedToken) === attempt
				? new Map(current).set(submittedToken, next)
				: current,
		);
	}

	if (shown?.status === "done") {
		return (
			<AuthPage
				legal={legal}
				title="Password changed"
				description="You were signed out on every device. Sign in with your new password."
			>
				<Button asChild className="w-full">
					<Link to="/login">Sign in</Link>
				</Button>
			</AuthPage>
		);
	}

	if (passedOn === undefined && !emailed && !linkError) {
		return (
			<AuthPage legal={legal} title="Choose a new password">
				<p className="text-sm text-muted-foreground">Reading your link…</p>
			</AuthPage>
		);
	}

	if (!token || linkError || shown?.status === "expired") {
		return (
			<AuthPage
				legal={legal}
				title="This link no longer works"
				description="A reset link works once, for one hour. Ask for a new one."
			>
				<Button asChild className="w-full">
					<Link to="/forgot-password">Send a new link</Link>
				</Button>
			</AuthPage>
		);
	}

	return (
		<AuthPage legal={legal} title="Choose a new password">
			<form onSubmit={onSubmit} className="space-y-4">
				<div className="space-y-2">
					<Label htmlFor="password">New password</Label>
					<Input
						id="password"
						name="password"
						type="password"
						minLength={8}
						autoComplete="new-password"
						autoFocus
						required
					/>
				</div>
				<div className="space-y-2">
					<Label htmlFor="confirm">Repeat it</Label>
					<Input
						id="confirm"
						name="confirm"
						type="password"
						minLength={8}
						autoComplete="new-password"
						required
					/>
				</div>
				{shown?.status === "error" && (
					<p role="alert" className="text-sm text-destructive">
						{shown.message}
					</p>
				)}
				<LiveButton type="submit" className="w-full" disabled={shown?.status === "pending"}>
					Change password
				</LiveButton>
			</form>
		</AuthPage>
	);
}
