import { createFileRoute } from "@tanstack/react-router";
import { RulesSettings } from "#/components/settings/rules-settings";
import { useDocumentTitle } from "#/lib/title";

export const Route = createFileRoute("/$workspace/settings/rules")({
	component: RulesPage,
});

function RulesPage() {
	useDocumentTitle("Rules");
	return <RulesSettings />;
}
