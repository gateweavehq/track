import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { AuthPage } from "#/components/auth-page";
import { LegalLinks } from "#/components/legal-links";
import { LiveButton } from "#/components/live-button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { authClient, inAuthorizationFlow } from "#/lib/auth-client";
import type { LegalLinks as LegalLinksType } from "#/lib/legal";
import { safeRedirect } from "#/lib/redirect";
import { getAuthOptions, getSession } from "#/lib/session";
import { signInRefusal } from "#/lib/sign-in-refusal";
import { useOpenDemo } from "#/lib/use-open-demo";

// Loose, so the parameters of an agent's authorization request stay in the URL. The OAuth client
// plugin reads them from there when signing in.
const loginSearch = z.looseObject({
	/** Where to go once signed in, such as the invitation that sent the user here. */
	redirect: z.string().optional().catch(undefined),
	/** Prefills the email field, for example with the address an invitation was sent to. */
	email: z.string().optional().catch(undefined),
	mode: z.enum(["sign-in", "sign-up"]).optional().catch(undefined),
	/** Why a sign-in through GitHub or another provider came back here. */
	error: z.string().optional().catch(undefined),
});

// The router parses search values when navigating in the app. Approval needs the original query.
function afterSignIn(value: string | undefined) {
	const href = safeRedirect(value) ?? "/";
	return { href, reloadDocument: /^\/connect\/(agent|source)\?/.test(href) };
}

export const Route = createFileRoute("/login")({
	validateSearch: loginSearch,
	beforeLoad: async ({ search, location }) => {
		// The two reads answer different questions and neither needs the other, but a loader
		// only starts once beforeLoad has finished - asking for the options there used to wait
		// for the session round trip. Start both together here instead: the options promise
		// travels to the loader through the context, and whoever is signed in never waits for it.
		const authOptions = getAuthOptions();
		// An authorization request can ask a signed-in user to sign in again (`prompt=login`).
		if (!inAuthorizationFlow(location.searchStr) && (await getSession())) {
			throw redirect(afterSignIn(search.redirect));
		}
		return { authOptions };
	},
	loader: async ({ context }) => await context.authOptions,
	component: LoginPage,
});

/** The provider's id in Better Auth. The server's constant is out of the browser's reach. */
const OIDC_PROVIDER = "oidc";

function LoginPage() {
	const options = Route.useLoaderData();
	return options.demo ? <DemoLogin legal={options.legal} /> : <SignInForm />;
}

/** The public demo has no accounts to sign in to: each visitor gets a private sandbox. */
function DemoLogin({ legal }: { legal: LegalLinksType | undefined }) {
	const open = useOpenDemo();

	return (
		<AuthPage
			legal={legal}
			title="Try Gateweave Track"
			description="Open-source, realtime issue tracking on Cloudflare."
		>
			<p className="text-sm text-muted-foreground">
				You get a private sample workspace with teams, issues and comments. Nobody else can see it,
				and it is deleted a day after you open it. Open it in a second tab to see changes sync live.
			</p>
			<LiveButton className="w-full" onClick={open}>
				Open a demo workspace
			</LiveButton>
		</AuthPage>
	);
}

/**
 * This page's address without why the last attempt came back. A refusal ends in a redirect, so it
 * needs a page to return to, and that has to keep the query: on the way to an agent's authorization,
 * the query is what that authorization carries on from.
 */
function thisPage() {
	const query = new URLSearchParams(window.location.search);
	query.delete("error");
	query.delete("error_description");
	const rest = query.toString();
	return `/login${rest && `?${rest}`}`;
}

type SignInFailure = { message: string; code?: string | undefined };

/** "Continue with …": sends someone to GitHub or the configured provider, and back to `next`. */
function ProviderButton({
	provider,
	label,
	next,
	onFailure,
}: {
	provider: "github" | typeof OIDC_PROVIDER;
	label: string;
	next: string;
	onFailure: (failure: SignInFailure | null) => void;
}) {
	const [pending, setPending] = useState(false);

	async function onClick() {
		setPending(true);
		onFailure(null);
		const unavailable = `We could not reach ${label}. Try again, or use your Track password.`;
		try {
			const result = await authClient.signIn.social({
				provider,
				callbackURL: next,
				errorCallbackURL: thisPage(),
			});
			if (result.error) {
				const { code, message } = result.error;
				onFailure({
					code,
					message: code === "PROVIDER_NOT_FOUND" ? unavailable : (message ?? unavailable),
				});
			}
		} catch {
			onFailure({ message: unavailable });
		} finally {
			// Returning from the provider can restore this page with the button still disabled.
			setPending(false);
		}
	}

	return (
		<LiveButton variant="outline" className="w-full" disabled={pending} onClick={onClick}>
			{`Continue with ${label}`}
		</LiveButton>
	);
}

function SignInForm() {
	const options = Route.useLoaderData();
	const search = Route.useSearch();
	const destination = afterSignIn(search.redirect);
	const next = destination.href;
	const router = useRouter();
	const [mode, setMode] = useState<"sign-in" | "sign-up">(search.mode ?? "sign-in");
	const [recoveryEmail, setRecoveryEmail] = useState(search.email ?? "");
	const [error, setError] = useState<SignInFailure | null>(() => {
		const message = signInRefusal(search.error);
		return message ? { message, code: search.error } : null;
	});
	const [pending, setPending] = useState(false);
	const [invalidFields, setInvalidFields] = useState<Partial<Record<string, boolean>>>({});
	const submissionInFlight = useRef(false);
	const errorSummary = useRef<HTMLParagraphElement>(null);
	const needsInvitation = error?.code === "SIGN_UP_CLOSED";
	const submitLabel = mode === "sign-in" ? "Sign in" : "Create account";
	const pendingLabel = mode === "sign-in" ? "Signing in…" : "Creating account…";

	useEffect(() => {
		if (error) errorSummary.current?.focus();
	}, [error]);

	function updateFieldValidity(event: FormEvent<HTMLFormElement>) {
		const field = event.target;
		if (!(field instanceof HTMLInputElement)) return;
		const name = field.name;
		const invalid = !field.validity.valid;
		const reported = event.type === "invalid";
		setInvalidFields((current) => {
			if (!reported && !Object.hasOwn(current, name)) return current;
			return current[name] === invalid ? current : { ...current, [name]: invalid };
		});
	}

	async function onSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (submissionInFlight.current) return;
		const form = new FormData(event.currentTarget);
		const email = String(form.get("email"));
		const password = String(form.get("password"));
		// A password manager can fill the field without firing a change event.
		setRecoveryEmail(email);
		submissionInFlight.current = true;
		setPending(true);
		setError(null);
		let redirecting = false;
		try {
			const result =
				mode === "sign-in"
					? await authClient.signIn.email({ email, password })
					: await authClient.signUp.email({
							email,
							password,
							name: String(form.get("name")),
							// Where the verification email brings them back to, such as an invitation.
							callbackURL: next,
						});
			if (result.error) {
				setError({
					code: result.error.code,
					message: result.error.message ?? "Something went wrong",
				});
				return;
			}
			if (mode === "sign-up" && options.email) {
				toast.success("Check your email", {
					description: `We sent a link to verify ${email}.`,
				});
			}
			// Preserve an authorization redirect the auth client is performing. An incomplete
			// authorization URL can still get an ordinary sign-in response without a redirect.
			const data = result.data;
			redirecting =
				inAuthorizationFlow(window.location.search) &&
				!!data &&
				"redirect" in data &&
				data.redirect === true &&
				"url" in data &&
				typeof data.url === "string" &&
				data.url.length > 0;
			if (redirecting) return;
			if (!destination.reloadDocument) await router.invalidate();
			await router.navigate(destination);
		} catch {
			setError({
				message:
					mode === "sign-in"
						? "Could not sign in. Try again."
						: "Could not create your account. Try again.",
			});
		} finally {
			if (!redirecting) {
				submissionInFlight.current = false;
				setPending(false);
			}
		}
	}

	return (
		<main className="flex min-h-svh items-center justify-center p-6">
			<div className="w-full max-w-sm space-y-6">
				<div className="space-y-1.5 text-center">
					<h1 className="text-xl font-semibold tracking-tight">
						{mode === "sign-in" ? "Sign in to Gateweave Track" : "Create your account"}
					</h1>
					{!needsInvitation && (
						<p className="text-sm text-muted-foreground">
							{mode === "sign-in" && options.signUpClosed
								? "Members can sign in without a new invitation."
								: "Open-source, realtime issue tracking."}
						</p>
					)}
				</div>

				{error && (
					<p
						id="sign-in-error"
						ref={errorSummary}
						role="alert"
						tabIndex={-1}
						className={
							needsInvitation
								? "rounded-lg border bg-muted/40 p-4 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
								: "rounded-md border border-destructive/40 p-3 text-sm text-destructive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-destructive"
						}
					>
						{needsInvitation ? signInRefusal("SIGN_UP_CLOSED") : error.message}
						{needsInvitation && mode === "sign-in" && options.github && (
							<span className="mt-1 block">
								If GitHub chose a different account, switch to your linked account on GitHub and try
								again.
							</span>
						)}
						{needsInvitation && options.email && (
							<Link
								to="/forgot-password"
								state={{ recoveryEmail }}
								className="mt-2 inline-block py-1 font-medium underline underline-offset-4"
							>
								Reset your Track password
							</Link>
						)}
					</p>
				)}

				{(options.oidc || options.github) && (
					<>
						{options.oidc && (
							<ProviderButton
								provider={OIDC_PROVIDER}
								label={options.oidc}
								next={next}
								onFailure={setError}
							/>
						)}
						{options.github && (
							<div className="space-y-2">
								<ProviderButton provider="github" label="GitHub" next={next} onFailure={setError} />
								{mode === "sign-in" && options.signUpClosed && !needsInvitation && (
									<p className="text-center text-sm text-muted-foreground">
										Use the GitHub account you linked to Track.
									</p>
								)}
							</div>
						)}
						<div className="flex items-center gap-3 text-xs text-muted-foreground">
							<span className="h-px flex-1 bg-border" />
							or
							<span className="h-px flex-1 bg-border" />
						</div>
					</>
				)}

				<form
					method="post"
					aria-busy={pending}
					aria-describedby={error ? "sign-in-error" : undefined}
					onInvalid={updateFieldValidity}
					onInput={updateFieldValidity}
					onSubmit={onSubmit}
					className="space-y-4"
				>
					{mode === "sign-up" && (
						<div className="space-y-2">
							<Label htmlFor="name">Name</Label>
							<Input
								id="name"
								name="name"
								autoComplete="name"
								maxLength={100}
								required
								aria-invalid={invalidFields.name || undefined}
								className="user-invalid:border-destructive"
							/>
						</div>
					)}
					<div className="space-y-2">
						<Label htmlFor="email">Email</Label>
						<Input
							id="email"
							name="email"
							type="email"
							autoComplete="email"
							defaultValue={recoveryEmail}
							onChange={(event) => setRecoveryEmail(event.currentTarget.value)}
							aria-invalid={invalidFields.email || undefined}
							className="user-invalid:border-destructive"
							required
						/>
					</div>
					<div className="space-y-2">
						<div className="flex items-baseline justify-between">
							<Label htmlFor="password">Password</Label>
							{mode === "sign-in" && options.email && (
								<Link
									to="/forgot-password"
									state={{ recoveryEmail }}
									className="text-sm font-medium underline-offset-4 hover:underline"
								>
									Forgot password?
								</Link>
							)}
						</div>
						<Input
							id="password"
							name="password"
							type="password"
							minLength={8}
							autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
							aria-invalid={invalidFields.password || undefined}
							className="user-invalid:border-destructive"
							required
						/>
					</div>
					<LiveButton type="submit" className="w-full" disabled={pending}>
						{pending ? pendingLabel : submitLabel}
					</LiveButton>
				</form>

				<div className="space-y-2 text-center text-sm text-muted-foreground">
					{options.signUpClosed && (!needsInvitation || options.askForAccess) && (
						<p role="note" aria-label="New accounts">
							{!needsInvitation && "New accounts are by invitation only."}
							{options.askForAccess && (
								<>
									{" "}
									<a
										href={options.askForAccess}
										target="_blank"
										rel="noreferrer"
										className="font-medium text-foreground underline underline-offset-4"
									>
										Ask for access
									</a>
								</>
							)}
						</p>
					)}
					<p>
						{mode === "sign-up"
							? "Already have an account? "
							: options.signUpClosed
								? "Have an invitation? "
								: "New to Gateweave Track? "}
						<button
							type="button"
							disabled={pending}
							className="font-medium text-foreground underline-offset-4 hover:underline"
							onClick={() => {
								setMode(mode === "sign-in" ? "sign-up" : "sign-in");
								setError(null);
								setInvalidFields({});
							}}
						>
							{mode === "sign-in" ? "Create an account" : "Sign in"}
						</button>
					</p>
				</div>

				<LegalLinks links={options.legal} agreeing />
			</div>
		</main>
	);
}
