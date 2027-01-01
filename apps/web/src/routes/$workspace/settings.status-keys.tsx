import { createFileRoute } from "@tanstack/react-router";
import { StatusKeysSettings } from "#/components/settings/status-keys-settings";
import { useDocumentTitle } from "#/lib/title";

export const Route = createFileRoute("/$workspace/settings/status-keys")({
	component: StatusKeysPage,
});

function StatusKeysPage() {
	const { workspace } = Route.useParams();
	useDocumentTitle("Status keys");
	return <StatusKeysSettings workspace={workspace} />;
}
