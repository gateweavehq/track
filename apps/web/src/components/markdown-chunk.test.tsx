// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);
vi.mock("#/lib/queries", () => ({ useMembersById: () => new Map() }));

import { loadMarkdownView } from "./markdown";

// A tab open since before a release asks for a renderer chunk that is no longer there.
it("shows the text as written when the renderer chunk cannot be loaded", async () => {
	const { default: View } = await loadMarkdownView(() =>
		Promise.reject(new TypeError("Failed to fetch dynamically imported module")),
	);
	const page = render(<View source={"Pickup at **08:00**, pier 2."} members={new Map()} />);
	expect(page.getByText("Pickup at **08:00**, pier 2.")).toBeTruthy();
});
