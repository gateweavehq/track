// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// A page that failed or is missing said "ask whoever runs this server" and gave no way there.
// It now shows the deployment's legal pages, asked for only then; a deployment without them, or
// a page offline, looks as it did.

const { getLegalLinks } = vi.hoisted(() => ({ getLegalLinks: vi.fn() }));
vi.mock("#/lib/legal-links-fn", () => ({ getLegalLinks }));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	useRouter: () => ({ invalidate: vi.fn() }),
}));

const { RouteError } = await import("./route-error");

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

/** Waits until the page asked and took the answer in. */
async function answered() {
	await vi.waitFor(() => expect(getLegalLinks).toHaveBeenCalled());
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
	getLegalLinks.mockClear();
}

describe("where to reach whoever runs the server", () => {
	it("links the legal notice on a page that failed to load", async () => {
		getLegalLinks.mockResolvedValue({ notice: "https://legal.test/notice" });
		render(<RouteError error={new Error("boom")} reset={() => {}} />);
		const link = await screen.findByRole("link", { name: "Legal notice" });
		expect(link.getAttribute("href")).toBe("https://legal.test/notice");
		expect(screen.getByText("To reach whoever runs this server:")).toBeTruthy();
	});

	it("adds nothing where the deployment set no legal page, or the answer does not come", async () => {
		getLegalLinks.mockResolvedValue(null);
		const { container, unmount } = render(
			<RouteError error={new Error("boom")} reset={() => {}} />,
		);
		await answered();
		expect(container.textContent).not.toContain("To reach whoever runs this server");
		unmount();

		getLegalLinks.mockRejectedValue(new Error("offline"));
		const second = render(<RouteError error={new Error("boom")} reset={() => {}} />);
		await answered();
		expect(second.container.textContent).not.toContain("To reach whoever runs this server");
	});
});
