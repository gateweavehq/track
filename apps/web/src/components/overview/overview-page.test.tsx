// @vitest-environment happy-dom
import type { Member } from "@gateweave/track-protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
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

// The real one reads members from the replica and loads its renderer later; its safety has its own tests.
vi.mock("#/components/markdown", async () => {
	const { MarkdownView } = await import("#/components/markdown-view");
	return { Markdown: MarkdownView };
});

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

const nobody = async () => {};
function sections(
	state: WaitingState,
	items: NeedsYou[] = [],
	missing: string[] = [],
	onAnswer: (item: NeedsYou, body: string) => Promise<void> = nobody,
) {
	return (
		<OverviewSections
			workspace="ws"
			state={state}
			waiting={{
				items,
				missing: missing.map((key) => ({ commentId: key, key, dueAt: null })),
			}}
			proposals={0}
			working={[]}
			reviews={[]}
			done={[]}
			members={new Map([["a", { id: "a", name: "Ada" } as Member]])}
			now={NOW}
			onAskAgain={() => {}}
			onAnswer={onAnswer}
		/>
	);
}
const render = (...args: Parameters<typeof sections>) => renderToStaticMarkup(sections(...args));
const ready = (more = false, checking = false): WaitingState => ({
	status: "ready",
	answer: { requests: [], more },
	checking,
});
const NOTHING = "No question waits for your answer.";

it("says that nothing waits only when the server said so", () => {
	expect(render(ready())).toContain(NOTHING);
	expect(render({ status: "loading" })).not.toContain(NOTHING);
	expect(render({ status: "failed", answer: null })).not.toContain(NOTHING);
	expect(render(ready(), [], ["ENG-1"])).not.toContain(NOTHING);
	// A comment arrived after the server's answer, and it may be a question.
	expect(render(ready(false, true))).not.toContain(NOTHING);
});

it("says when it could not check and offers another try", () => {
	const html = render({ status: "failed", answer: null });
	expect(html).toContain("Could not check what waits for you");
	expect(html).toContain("Try again");
});

it("keeps the questions it knows when a later check fails, under the warning", () => {
	const html = render({ status: "failed", answer: { requests: [], more: false } }, [question]);
	expect(html).toContain("Raise the price?");
	expect(html).toContain("something may be missing");
});

it("leads to a question whose text is not here, counts it, and says when the list is cut off", () => {
	const html = render(ready(), [question], ["ENG-7"]);
	expect(html).toContain("ENG-7");
	expect(html).toMatch(/Needs you<span[^>]*>2</);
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

it("shows a question as it was written, and starts a very long one as a preview", async () => {
	const short = { ...question, body: "**Open it?**\n\n- **Yes:** today\n- **No:** never" };
	const html = render(ready(), [short]);
	expect(html).toMatch(/<strong[^>]*>Open it\?</);
	expect(html).toMatch(/<li[^>]*><strong[^>]*>No:/);
	expect(html).not.toContain("Show all");

	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);
	const long = { ...question, body: `${"word ".repeat(300)}THE END` };
	await act(async () => root.render(sections(ready(), [long])));
	const toggle = [...container.querySelectorAll("button")].find(
		(b) => b.textContent === "Show all",
	);
	expect(container.textContent).not.toContain("THE END");
	expect(toggle?.getAttribute("aria-expanded")).toBe("false");
	await act(async () => toggle?.click());
	expect(container.textContent).toContain("THE END");
	expect(toggle?.textContent).toBe("Show less");
	await act(async () => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});

it("sends an answer from the card, and keeps the text when the server refuses it", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const onAnswer = vi.fn(nobody).mockRejectedValueOnce(new Error("refused"));
	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);
	const press = (name: string) =>
		act(async () => {
			const button = [...container.querySelectorAll("button")].find((b) => b.textContent === name);
			if (!button) throw new Error(`No button ${name}`);
			button.click();
		});
	const text = () => container.querySelector("textarea");
	await act(async () => root.render(sections(ready(), [question], [], onAnswer)));

	await press("Answer");
	await act(async () => {
		const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
		set?.call(text(), " Yes, from Monday ");
		text()?.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await press("Send answer");
	expect(onAnswer).toHaveBeenLastCalledWith(question, "Yes, from Monday");
	expect(container.textContent).toContain("Not sent.");
	expect(text()?.value).toBe(" Yes, from Monday ");

	await press("Send answer");
	expect(onAnswer).toHaveBeenCalledTimes(2);
	expect(container.textContent).toContain("Answer sent.");
	expect(text()).toBeNull();
	await act(async () => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});
