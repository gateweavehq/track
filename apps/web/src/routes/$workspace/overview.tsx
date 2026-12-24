import { createFileRoute } from "@tanstack/react-router";
import { OverviewPage } from "#/components/overview/overview-page";
import { useDocumentTitle } from "#/lib/title";

export const Route = createFileRoute("/$workspace/overview")({ component: Overview });

function Overview() {
	useDocumentTitle("Overview");
	return <OverviewPage />;
}
