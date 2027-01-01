import { lazy, Suspense } from "react";
import { useMembersById } from "#/lib/queries";
import { cn } from "#/lib/utils";

// The Markdown renderer is most of a chunk on its own, and only issue pages need it, so it loads
// with the first of them instead of with every page. Until it arrives the text shows as written.
// A tab open since before a release asks for a chunk the release removed: then the text stays as
// written rather than ending in an error screen, and a reload brings the new renderer.
export function loadMarkdownView(
	load: () => Promise<typeof import("./markdown-view")> = () => import("./markdown-view"),
) {
	return load().then(
		(module) => ({ default: module.MarkdownView }),
		() => ({ default: PlainText }),
	);
}
const MarkdownView = lazy(() => loadMarkdownView());

function PlainText({
	source,
	className,
}: {
	source: string;
	className?: string;
	members?: unknown;
}) {
	return (
		<div className={cn("text-sm leading-relaxed break-words whitespace-pre-wrap", className)}>
			{source}
		</div>
	);
}

export function Markdown({ source, className }: { source: string; className?: string }) {
	const members = useMembersById();
	return (
		<Suspense
			fallback={
				<div className={cn("text-sm leading-relaxed break-words whitespace-pre-wrap", className)}>
					{source}
				</div>
			}
		>
			<MarkdownView source={source} className={className} members={members} />
		</Suspense>
	);
}
