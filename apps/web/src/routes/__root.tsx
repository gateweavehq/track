import { TanStackDevtools } from "@tanstack/react-devtools";
import { createRootRoute, HeadContent, Link, Scripts } from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import { type ReactNode, useEffect } from "react";
import { DemoOpening, useOpeningActive } from "#/components/demo-opening";
import { DeploymentContact } from "#/components/legal-links";
import { Button } from "#/components/ui/button";
import { OFFLINE_ATTACHMENT_NOTICES, Toaster } from "#/components/ui/sonner";
import { Notice } from "#/components/workspace/notice";
import { registerServiceWorker } from "#/lib/service-worker";
import { isMissingWorkspacePath } from "#/lib/slug";
import { PRODUCT_TITLE } from "#/lib/title";
import appCss from "../styles.css?url";

const description = "Open-source, realtime issue tracking.";
const pageNames = new Map([
	["/login", "Sign in"],
	["/forgot-password", "Reset your Track password"],
	["/reset-password", "Choose a new password"],
	["/verify-email", "Confirm your address"],
	["/invite/", "Invitation"],
	["/invite/$invitationId", "Invitation"],
]);

export const Route = createRootRoute({
	head: ({ matches }) => {
		const leaf = matches.at(-1);
		const routeId: string = leaf?.routeId ?? "";
		let page = pageNames.get(routeId);
		if (routeId === "/login" && leaf && "mode" in leaf.search && leaf.search.mode === "sign-up") {
			page = "Create your account";
		}
		// During server rendering the head can run before the router marks a missing page.
		if (
			matches.some(
				({ status, params }) =>
					status === "notFound" ||
					("workspace" in params &&
						typeof params.workspace === "string" &&
						isMissingWorkspacePath(params.workspace)),
			)
		)
			page = "Page not found";
		const title = page ? `${page} · ${PRODUCT_TITLE}` : PRODUCT_TITLE;
		return {
			meta: [
				{ charSet: "utf-8" },
				{ name: "viewport", content: "width=device-width, initial-scale=1" },
				{ title },
				{ name: "description", content: description },
				{ property: "og:title", content: title },
				{ property: "og:description", content: description },
				{ property: "og:type", content: "website" },
				{ name: "twitter:card", content: "summary" },
				{ name: "twitter:title", content: title },
				{ name: "twitter:description", content: description },
				// Matches --background, so an installed app's title bar blends into the page.
				{ name: "theme-color", content: "#ffffff", media: "(prefers-color-scheme: light)" },
				{ name: "theme-color", content: "#09090b", media: "(prefers-color-scheme: dark)" },
				{ name: "apple-mobile-web-app-title", content: "Track" },
			],
			links: [
				{ rel: "stylesheet", href: appCss },
				{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
				{ rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
				{ rel: "manifest", href: "/manifest.webmanifest" },
			],
		};
	},
	shellComponent: RootDocument,
	notFoundComponent: NotFound,
});

function RootDocument({ children }: { children: ReactNode }) {
	useEffect(registerServiceWorker, []);
	// Behind the demo's opening screen, nothing should take focus or clicks.
	const opening = useOpeningActive();

	return (
		<html lang="en">
			<head>
				<HeadContent />
			</head>
			<body>
				<div className="contents" inert={opening}>
					{children}
				</div>
				<DemoOpening />
				<Toaster />
				{/* Keep the regular notification shortcut on the stack with actions. */}
				<Toaster
					id={OFFLINE_ATTACHMENT_NOTICES}
					position="top-center"
					hotkey={[]}
					customAriaLabel="Offline attachment notices"
				/>
				{import.meta.env.DEV && (
					<TanStackDevtools
						config={{ position: "bottom-right" }}
						plugins={[{ name: "TanStack Router", render: <TanStackRouterDevtoolsPanel /> }]}
					/>
				)}
				<Scripts />
			</body>
		</html>
	);
}

function NotFound() {
	return (
		<main className="grid min-h-svh place-items-center">
			<Notice
				title="Page not found"
				action={
					<Button asChild variant="outline">
						<Link to="/">Go to Gateweave Track</Link>
					</Button>
				}
			>
				Check the address, or start from your workspaces.
				<DeploymentContact />
			</Notice>
		</main>
	);
}
