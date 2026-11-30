import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import { useWorkspace } from "#/components/workspace/context";

export function CopyIssueLinkButton({ issueKey }: { issueKey: string }) {
	const { slug } = useWorkspace();

	async function copyIssueLink() {
		const url = new URL(
			`/${encodeURIComponent(slug)}/issue/${encodeURIComponent(issueKey)}`,
			window.location.origin,
		).href;
		try {
			await navigator.clipboard.writeText(url);
			toast.success("Issue link copied", { description: url });
		} catch {
			toast.error("Could not copy the issue link");
		}
	}

	return (
		<Button
			variant="ghost"
			size="icon"
			className="size-8"
			aria-label="Copy issue link"
			title="Copy issue link"
			onClick={copyIssueLink}
		>
			<Copy />
		</Button>
	);
}
