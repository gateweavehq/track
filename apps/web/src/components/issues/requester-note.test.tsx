// @vitest-environment happy-dom
import { INTAKE_FORM_ACTOR_ID, type Issue } from "@gateweave/track-protocol";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Whoever filed a request through a form never sees comments, and a decision whose email did
// not go used to vanish: the request's page now names their address as a mail link and says
// when the decision was not sent, for a person to send once more.

const { getRequester, resendRequesterDecision, role } = vi.hoisted(() => ({
	getRequester: vi.fn(),
	resendRequesterDecision: vi.fn(),
	role: { current: "member" },
}));
vi.mock("#/lib/intake", () => ({ getRequester, resendRequesterDecision }));
vi.mock("#/components/workspace/context", () => ({
	useWorkspace: () => ({ slug: "acme", userId: "user-1" }),
	useMyRole: () => role.current,
	useWorkspaceActions: () => ({}),
	useTeamStatuses: () => [],
	useTeams: () => [],
}));
vi.mock("@gateweave/track-sync-client/react", () => ({ useSyncClient: () => null }));

const { RequesterNote } = await import("./intake");

const issue = (creatorId: string) => ({ id: "issue-1", creatorId }) as unknown as Issue;

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	role.current = "member";
});

describe("the requester on a request's page", () => {
	it("names their address as a mail link and says comments do not reach them", async () => {
		getRequester.mockResolvedValue({ email: "sam@customer.test", unsent: null });
		render(<RequesterNote issue={issue(INTAKE_FORM_ACTOR_ID)} />);
		const link = await screen.findByRole("link", { name: "sam@customer.test" });
		expect(link.getAttribute("href")).toBe("mailto:sam@customer.test");
		expect(screen.getByText(/Comments here do not reach them/)).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
	});

	it("says a decision was not sent, and a press sends it once", async () => {
		getRequester.mockResolvedValue({
			email: "sam@customer.test",
			unsent: { accepted: false, at: 1 },
		});
		resendRequesterDecision.mockResolvedValue("sent");
		render(<RequesterNote issue={issue(INTAKE_FORM_ACTOR_ID)} />);
		expect((await screen.findByRole("status")).textContent).toMatch(
			/The email telling them it was declined was not sent/,
		);
		fireEvent.click(screen.getByRole("button", { name: "Send it again" }));
		await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
		expect(resendRequesterDecision).toHaveBeenCalledTimes(1);
		expect(resendRequesterDecision).toHaveBeenCalledWith({
			data: { workspace: "acme", issueId: "issue-1" },
		});
	});

	it("says so when it still could not go", async () => {
		getRequester.mockResolvedValue({
			email: "sam@customer.test",
			unsent: { accepted: true, at: 1 },
		});
		resendRequesterDecision.mockResolvedValue("skipped");
		render(<RequesterNote issue={issue(INTAKE_FORM_ACTOR_ID)} />);
		fireEvent.click(await screen.findByRole("button", { name: "Send it again" }));
		expect(
			await screen.findByText(/It still was not: this server sends no email to them now/),
		).toBeTruthy();
	});

	it("keeps saying so when another page is sending it, until the server says it went", async () => {
		const unsent = { accepted: true, at: 1 };
		getRequester.mockResolvedValue({ email: "sam@customer.test", unsent });
		resendRequesterDecision.mockResolvedValue("none");
		render(<RequesterNote issue={issue(INTAKE_FORM_ACTOR_ID)} />);
		const again = await screen.findByRole("button", { name: "Send it again" });
		fireEvent.click(again);
		await waitFor(() => expect(getRequester).toHaveBeenCalledTimes(2));
		expect(screen.getByRole("status").textContent).toContain("was not sent");

		getRequester.mockResolvedValue({ email: "sam@customer.test", unsent: null });
		fireEvent.click(await screen.findByRole("button", { name: "Send it again" }));
		await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
	});

	it("looks again after a decision, whose email goes a little later", async () => {
		vi.useFakeTimers();
		try {
			getRequester.mockResolvedValue({ email: "sam@customer.test", unsent: null });
			const waiting = { ...issue(INTAKE_FORM_ACTOR_ID), intake: true };
			const { rerender } = render(<RequesterNote issue={waiting} />);
			await act(() => vi.advanceTimersByTimeAsync(60_000));
			expect(getRequester).toHaveBeenCalledTimes(1);

			rerender(<RequesterNote issue={{ ...waiting, intake: false }} />);
			getRequester.mockResolvedValue({
				email: "sam@customer.test",
				unsent: { accepted: true, at: 1 },
			});
			await act(() => vi.advanceTimersByTimeAsync(15_000));
			expect(screen.getByRole("status").textContent).toContain("accepted was not sent");
		} finally {
			vi.useRealTimers();
		}
	});

	it("shows nothing for a request a member filed, and asks nothing", () => {
		const { container } = render(<RequesterNote issue={issue("user-1")} />);
		expect(container.textContent).toBe("");
		expect(getRequester).not.toHaveBeenCalled();
	});

	it("gives an agent no button", async () => {
		role.current = "agent";
		getRequester.mockResolvedValue({
			email: "sam@customer.test",
			unsent: { accepted: true, at: 1 },
		});
		render(<RequesterNote issue={issue(INTAKE_FORM_ACTOR_ID)} />);
		await screen.findByRole("status");
		expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
	});
});
