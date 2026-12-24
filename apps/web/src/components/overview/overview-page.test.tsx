// @vitest-environment happy-dom
import type { Member } from "@gateweave/track-protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { NeedsYou } from "#/lib/overview";
import type { WaitingState } from "./overview-page";

// The links are TanStack's; these tests check what the page says, not navigation.
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	Link: ({ children, className }: { children: React.ReactNode; className?: string }) => (
		<a href="/" className={className}>
			{children}
		</a>
	),
}));

const { OverviewSections } = await import("./overview-page");

const NOW = 1_800_000_000_000;
const question: NeedsYou = {
	id: "i",
	key: "ENG-1",
	title: "Raise the price?",
	commentId: "c",
	authorId: "a",
	body: "**Yes or no?** <script>alert(1)</script>",
	askedAt: NOW - 60_000,
	dueAt: NOW - 1,
	overdue: true,
};

function render(state: WaitingState, items: NeedsYou[] = [], missing = 0) {
	return renderToStaticMarkup(
		<OverviewSections
			workspace="ws"
			state={state}
			waiting={{ items, missing }}
			proposals={0}
			working={[]}
			reviews={[]}
			done={[]}
			members={new Map([["a", { id: "a", name: "Ada" } as Member]])}
			now={NOW}
			onAskAgain={() => {}}
		/>,
	);
}
const ready = (more = false): WaitingState => ({
	status: "ready",
	answer: { requests: [], more },
});
const NOTHING = "No question waits for your answer.";

it("says that nothing waits only when the server said so", () => {
	expect(render(ready())).toContain(NOTHING);
	expect(render({ status: "loading" })).not.toContain(NOTHING);
	expect(render({ status: "failed" })).not.toContain(NOTHING);
	expect(render(ready(), [], 1)).not.toContain(NOTHING);
});

it("says when it could not check and offers another try", () => {
	const html = render({ status: "failed" });
	expect(html).toContain("Could not check what waits for you");
	expect(html).toContain("Try again");
});

it("says when questions are still loading or cut off", () => {
	expect(render(ready(), [], 2)).toContain("2 more questions are");
	expect(render(ready(true), [question])).toContain("More questions wait.");
});

it("shows who asks, what, and that it is overdue, with the text as text", () => {
	const html = render(ready(), [question]);
	expect(html).toContain("Raise the price?");
	expect(html).toContain("Ada");
	expect(html).toContain("Was due");
	expect(html).not.toContain("<script>");
	expect(html).not.toContain("**");
});
