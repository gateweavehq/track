// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});
vi.mock("#/lib/queries", () => ({ useMembersById: () => new Map() }));

import { loadMarkdownView } from "./markdown";

const TEXT = "Pickup at **08:00**, pier 2.";
const failed = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));
const renderer = { MarkdownView: () => <p>rendered</p> } as unknown as Awaited<
	ReturnType<NonNullable<Parameters<typeof loadMarkdownView>[0]>>
>;

// A tab open since before a release asks for a renderer chunk that is no longer there.
it("shows the text as written when the renderer chunk cannot be loaded", async () => {
	const { default: View } = await loadMarkdownView(failed);
	const page = render(<View source={TEXT} members={new Map()} />);
	expect(page.getByText(TEXT)).toBeTruthy();
});

// The connection was gone for a moment when the first issue opened.
it("renders the text once the chunk can be loaded, with one request for all texts", async () => {
	vi.useFakeTimers();
	const load = vi
		.fn<() => Promise<typeof renderer>>()
		.mockImplementationOnce(failed)
		.mockImplementationOnce(failed)
		.mockResolvedValue(renderer);
	const { default: View } = await loadMarkdownView(load);
	const page = render(
		<>
			<View source={TEXT} members={new Map()} />
			<View source={TEXT} members={new Map()} />
		</>,
	);
	await act(() => vi.advanceTimersByTimeAsync(1_000));
	expect(page.getAllByText(TEXT)).toHaveLength(2);
	expect(load).toHaveBeenCalledTimes(2);

	await act(() => vi.advanceTimersByTimeAsync(2_000));
	expect(page.getAllByText("rendered")).toHaveLength(2);
	expect(load).toHaveBeenCalledTimes(3);
	await act(() => vi.advanceTimersByTimeAsync(600_000));
	expect(load).toHaveBeenCalledTimes(3);
});

// The chunk of a build that is gone never comes: asking for ever helps nobody.
it("stops asking for a chunk that does not come, and says to reload", async () => {
	vi.useFakeTimers();
	const load = vi.fn<() => Promise<typeof renderer>>().mockImplementation(failed);
	const { default: View } = await loadMarkdownView(load);
	const page = render(<View source={TEXT} members={new Map()} />);
	await act(() => vi.advanceTimersByTimeAsync(3_600_000));
	expect(load).toHaveBeenCalledTimes(6);
	expect(page.getByText(TEXT)).toBeTruthy();
	expect(page.getByText("Reload the page to see formatting.")).toBeTruthy();
});
