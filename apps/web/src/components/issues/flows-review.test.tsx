// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { FlowsReview } from "./flows-review";

const review = {
	approval_id: "4a135de0-f72c-4820-ae17-11cc266f3edd",
	release_key: "private",
	destination: { channel: "linkedin", account: "Exact Account" },
	text: "Exact draft\nline two",
	source_evidence: "Exact evidence",
	media_digest: "sha256:exact",
	policy_revision: "policy-7",
	revision: "a".repeat(64),
	expires_at: Date.now() + 60000,
	outcome: "pending",
	consumed: false,
};
function mockFetch(reviewFetch: (url: string, init: RequestInit) => Promise<Response>) {
	vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
		url.endsWith("/timeline")
			? Promise.resolve(new Response(null, { status: 404 }))
			: reviewFetch(url, init),
	);
}
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});
it("shows exact Growth facts and hides decisions from a member", async () => {
	mockFetch(async () => Response.json({ review, canDecide: false }));
	const page = render(<FlowsReview workspace="pilot" issueId="issue" />);
	expect(await page.findByText(/Exact Account/)).toBeTruthy();
	expect(page.getByText(/Exact draft/).textContent).toContain("line two");
	expect(page.getByText(/Exact evidence/)).toBeTruthy();
	expect(page.getByText(/policy-7/)).toBeTruthy();
	expect(page.queryByRole("button", { name: "Approve" })).toBeNull();
});
it("does not replay after a stale start and requires a recheck", async () => {
	const calls = vi.fn(async (_url: string, init: RequestInit) =>
		init.body && JSON.parse(String(init.body)).decision
			? Response.json({ error: "stale" }, { status: 409 })
			: Response.json({ review, canDecide: true }),
	);
	mockFetch(calls);
	const page = render(<FlowsReview workspace="pilot" issueId="issue" />);
	fireEvent.click(await page.findByRole("button", { name: "Approve" }));
	await waitFor(() => expect(page.getByText(/Review changed/)).toBeTruthy());
	expect(page.queryByRole("button", { name: "Approve" })).toBeNull();
	expect(calls).toHaveBeenCalledTimes(2);
});
it("blocks decisions through a failed Recheck until a later explicit successful read", async () => {
	let finish: ((response: Response) => void) | undefined;
	let reads = 0;
	const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
		if (JSON.parse(String(init.body)).decision) return Response.json({ error: "unexpected" });
		reads++;
		if (reads === 1) return Response.json({ review, canDecide: true });
		if (reads === 2)
			return new Promise<Response>((resolve) => {
				finish = resolve;
			});
		return Response.json({ review, canDecide: true });
	});
	mockFetch(fetcher);
	const page = render(<FlowsReview workspace="pilot" issueId="issue" />);
	const approve = await page.findByRole("button", { name: "Approve" });
	fireEvent.click(page.getByRole("button", { name: "Recheck" }));
	expect(page.queryByRole("button", { name: "Approve" })).toBeNull();
	fireEvent.click(approve);
	expect(fetcher).toHaveBeenCalledTimes(2);
	finish?.(Response.json({ error: "unavailable" }, { status: 503 }));
	await page.findByText(/Review unavailable/);
	expect(page.queryByRole("button", { name: "Approve" })).toBeNull();
	fireEvent.click(page.getByRole("button", { name: "Recheck" }));
	expect(await page.findByRole("button", { name: "Approve" })).toBeTruthy();
});

it("ignores an older reply that arrives after a newer Recheck", async () => {
	const replies: Array<(response: Response) => void> = [];
	mockFetch(
		() =>
			new Promise<Response>((resolve) => {
				replies.push(resolve);
			}),
	);
	const page = render(<FlowsReview workspace="pilot" issueId="issue" />);
	await waitFor(() => expect(replies).toHaveLength(1));
	// A second explicit read starts before the first network reply has settled.
	fireEvent.click(page.getByRole("button", { name: "Recheck" }));
	await waitFor(() => expect(replies).toHaveLength(2));
	replies[1]?.(Response.json({ review: { ...review, text: "New facts" }, canDecide: true }));
	expect(await page.findByText(/New facts/)).toBeTruthy();
	replies[0]?.(Response.json({ review: { ...review, text: "Old facts" }, canDecide: true }));
	await waitFor(() => expect(page.queryByText(/Old facts/)).toBeNull());
	expect(page.getByText(/New facts/)).toBeTruthy();
});

it("does not show the previous issue's review during navigation", async () => {
	const fetcher = vi.fn(async () => Response.json({ review, canDecide: true }));
	mockFetch(fetcher);
	const page = render(<FlowsReview workspace="pilot" issueId="first" />);
	expect(await page.findByText(/Exact draft/)).toBeTruthy();
	page.rerender(<FlowsReview workspace="pilot" issueId="second" />);
	expect(page.queryByText(/Exact draft/)).toBeNull();
	expect(page.queryByRole("button", { name: "Approve" })).toBeNull();
});

it("shows stored Growth reports when the current review is unavailable", async () => {
	vi.stubGlobal("fetch", async (url: string) =>
		url.endsWith("/timeline")
			? Response.json({
					linked: true,
					earlier: false,
					transitions: [
						{ sequence: 1, state: "waiting" },
						{ sequence: 3, state: "sent" },
					],
				})
			: new Response(null, { status: 503 }),
	);
	const page = render(<FlowsReview workspace="pilot" issueId="issue" />);
	expect(await page.findByText("Release linked")).toBeTruthy();
	expect(await page.findByText(/Review unavailable/)).toBeTruthy();
	expect(page.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
		"Growth reported waiting",
		"Growth reported sent",
	]);
	expect(page.queryByRole("button", { name: "Approve" })).toBeNull();
});

it("keeps stored reports and the retry button through a failed timeline refresh", async () => {
	const refresh = Promise.withResolvers<Response>();
	const timeline = vi
		.fn<() => Promise<Response>>()
		.mockResolvedValueOnce(
			Response.json({
				linked: true,
				earlier: false,
				transitions: [{ sequence: 1, state: "waiting" }],
			}),
		)
		.mockReturnValueOnce(refresh.promise)
		.mockResolvedValueOnce(new Response(null, { status: 403 }));
	vi.stubGlobal("fetch", async (url: string) =>
		url.endsWith("/timeline") ? timeline() : new Response(null, { status: 404 }),
	);
	const page = render(<FlowsReview workspace="pilot" issueId="issue" />);
	await page.findByRole("region", { name: "Flows timeline" });
	const retry = page.getByRole("button", { name: "Recheck" });
	retry.focus();
	fireEvent.click(retry);
	expect(page.getByText("Growth reported waiting")).toBeTruthy();
	expect(document.activeElement).toBe(retry);
	refresh.resolve(new Response(null, { status: 503 }));
	await page.findByText(/Timeline unavailable/);
	expect(page.getByText("Growth reported waiting")).toBeTruthy();
	fireEvent.click(retry);
	await waitFor(() => expect(page.queryByText("Growth reported waiting")).toBeNull());
	expect(page.queryByRole("button", { name: "Recheck" })).toBeNull();
});

it("lets the member recheck an initial timeline failure when the review is absent", async () => {
	const timeline = vi
		.fn<() => Promise<Response>>()
		.mockRejectedValueOnce(new Error("unavailable"))
		.mockResolvedValueOnce(new Response(null, { status: 404 }));
	vi.stubGlobal("fetch", async (url: string) =>
		url.endsWith("/timeline") ? timeline() : new Response(null, { status: 404 }),
	);
	const page = render(<FlowsReview workspace="pilot" issueId="issue" />);
	await page.findByText(/Timeline unavailable/);
	await page.findByRole("region", { name: "Flows timeline" });
	fireEvent.click(page.getByRole("button", { name: "Recheck" }));
	await waitFor(() => expect(page.queryByRole("button", { name: "Recheck" })).toBeNull());
});
