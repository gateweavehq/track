import { createFileRoute, Link, Outlet } from "@tanstack/react-router";

import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";

export const Route = createFileRoute("/$workspace/settings")({
	component: SettingsLayout,
});

const TABS = [
	{ to: "/$workspace/settings/members", label: "Members" },
	{ to: "/$workspace/settings/agents", label: "Agents" },
	{ to: "/$workspace/settings/sources", label: "Sources" },
	{ to: "/$workspace/settings/teams", label: "Teams" },
	{ to: "/$workspace/settings/labels", label: "Labels" },
	{ to: "/$workspace/settings/rules", label: "Rules" },
	{ to: "/$workspace/settings/templates", label: "Templates" },
	{ to: "/$workspace/settings/webhooks", label: "Webhooks" },
	{ to: "/$workspace/settings/status-keys", label: "Status keys" },
	{ to: "/$workspace/settings/github", label: "GitHub" },
	{ to: "/$workspace/settings/audit", label: "Audit log" },
	{ to: "/$workspace/settings/import", label: "Import" },
	{ to: "/$workspace/settings/export", label: "Export" },
	{ to: "/$workspace/settings/notifications", label: "Notifications" },
] as const;

function SettingsLayout() {
	const { workspace } = Route.useParams();
	const admin = isAdmin(useMyRole());
	const { demo } = useWorkspace();
	const tabs = TABS.filter(
		(tab) => (tab.label !== "Sources" && tab.label !== "Status keys") || (admin && !demo),
	);
	return (
		<div className="h-full overflow-y-auto">
			{/* The row is wider than the page so every tab fits on a desktop; a narrow window scrolls it. */}
			<header className="sticky top-0 z-10 border-b bg-background">
				<div className="mx-auto flex h-12 max-w-5xl items-center gap-6 px-4 sm:px-6">
					<h1 className="shrink-0 text-sm font-medium">Settings</h1>
					<nav
						aria-label="Settings"
						className="flex h-full min-w-0 gap-4 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
					>
						{tabs.map((tab) => (
							<Link
								key={tab.to}
								to={tab.to}
								params={{ workspace }}
								className="flex h-full shrink-0 items-center border-b-2 text-sm"
								activeProps={{ className: "border-foreground text-foreground" }}
								inactiveProps={{
									className: "border-transparent text-muted-foreground hover:text-foreground",
								}}
							>
								{tab.label}
							</Link>
						))}
					</nav>
				</div>
			</header>
			<div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
				<div className="max-w-3xl">
					<Outlet />
				</div>
			</div>
		</div>
	);
}
