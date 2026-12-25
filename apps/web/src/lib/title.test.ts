// @vitest-environment happy-dom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useDocumentTitle } from "./title";

/** What `__root.tsx` names every page that has no title of its own. */
const PRODUCT_TITLE = "Gateweave Track";

// A page names the tab while it is on screen and gives the product's name back when it leaves.
// Most of Track's titles come from data the page loads (an issue, a team, a project), so a route's
// head cannot hold them: without this, a page with no title of its own kept the last page's
// (AGT-365, as Mail found in MAIL-69).

beforeEach(() => {
	document.title = PRODUCT_TITLE;
});
afterEach(cleanup);

describe("useDocumentTitle", () => {
	it("names the tab after the page", () => {
		renderHook(() => useDocumentTitle("Inbox"));
		expect(document.title).toBe("Inbox · Gateweave Track");
	});

	it("gives the product's name back when the page leaves", () => {
		const page = renderHook(() => useDocumentTitle("ENG-12 Fix login"));
		page.unmount();
		expect(document.title).toBe(PRODUCT_TITLE);
	});

	it("leaves the next page's title alone when one page follows another", () => {
		const first = renderHook(() => useDocumentTitle("Inbox"));
		first.unmount();
		renderHook(() => useDocumentTitle("My issues"));
		expect(document.title).toBe("My issues · Gateweave Track");
	});

	it("does not show the last item's name while the next one loads", () => {
		const page = renderHook(({ title }: { title: string | undefined }) => useDocumentTitle(title), {
			initialProps: { title: "ENG-12 Fix login" as string | undefined },
		});
		page.rerender({ title: undefined });
		expect(document.title).toBe(PRODUCT_TITLE);
		page.rerender({ title: "ENG-13 Fix logout" });
		expect(document.title).toBe("ENG-13 Fix logout · Gateweave Track");
	});
});
