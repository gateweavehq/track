import { type ComponentType, lazy, Suspense, useSyncExternalStore } from "react";
import { useMembersById } from "#/lib/queries";
import { cn } from "#/lib/utils";

type Renderer = typeof import("./markdown-view");
type View = Renderer["MarkdownView"];
type Load = () => Promise<Renderer>;

const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 60_000;

// The Markdown renderer is most of a chunk on its own, and only issue pages need it, so it loads
// with the first of them instead of with every page. Until it arrives the text shows as written.
// It can fail to: with the connection gone before the service worker has the page, or in a tab
// open since before a release that removed the chunk. Then the text stays as written rather than
// ending in an error screen, and the renderer is asked for again until it comes.
export function loadMarkdownView(
	load: Load = () => import("./markdown-view"),
): Promise<{ default: ComponentType<Parameters<View>[0]> }> {
	return load().then(
		(module) => ({ default: module.MarkdownView }),
		() => {
			const later = askUntilLoaded(load);
			return { default: (props) => <AsWrittenUntilLoaded later={later} {...props} /> };
		},
	);
}
const MarkdownView = lazy(() => loadMarkdownView());

function askUntilLoaded(load: Load) {
	let loaded: View | undefined;
	// One request at a time for all the texts of a page, and none while no page shows one.
	const waiting = new Set<() => void>();
	let wait = FIRST_WAIT_MS;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const askLater = () => {
		timer = setTimeout(async () => {
			try {
				loaded = (await load()).MarkdownView;
				for (const show of waiting) show();
			} catch {
				wait = Math.min(wait * 2, LONGEST_WAIT_MS);
				timer = undefined;
				if (waiting.size > 0) askLater();
			}
		}, wait);
	};
	const subscribe = (show: () => void) => {
		waiting.add(show);
		if (!loaded && timer === undefined) askLater();
		return () => {
			waiting.delete(show);
		};
	};

	return { subscribe, view: () => loaded };
}

function AsWrittenUntilLoaded({
	later,
	...props
}: Parameters<View>[0] & { later: ReturnType<typeof askUntilLoaded> }) {
	const Loaded = useSyncExternalStore(later.subscribe, later.view, () => undefined);
	return Loaded ? <Loaded {...props} /> : <AsWritten {...props} />;
}

function AsWritten({ source, className }: { source: string; className?: string }) {
	return (
		<div className={cn("text-sm leading-relaxed break-words whitespace-pre-wrap", className)}>
			{source}
		</div>
	);
}

export function Markdown({ source, className }: { source: string; className?: string }) {
	const members = useMembersById();
	return (
		<Suspense fallback={<AsWritten source={source} className={className} />}>
			<MarkdownView source={source} className={className} members={members} />
		</Suspense>
	);
}
