import { useEffect } from "react";

/** The tab's name for a page with no title of its own, as `__root.tsx` sets it. */
export const PRODUCT_TITLE = "Gateweave Track";

/**
 * Names the browser tab after what is on screen, e.g. "ENG-12 Fix login · Gateweave Track", and
 * gives the product's name back when the page leaves or its title goes away. Most titles come from
 * data the page loads, which a route's `head` cannot know, and the router writes the root's title
 * only when it changes: without the reset, a page with no title of its own kept the last page's.
 */
export function useDocumentTitle(title: string | undefined): void {
	useEffect(() => {
		if (!title) return;
		document.title = `${title} · ${PRODUCT_TITLE}`;
		return () => {
			document.title = PRODUCT_TITLE;
		};
	}, [title]);
}
