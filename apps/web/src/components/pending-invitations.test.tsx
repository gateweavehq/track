// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PendingInvitations } from "./pending-invitations";

const { navigate, organization } = vi.hoisted(() => ({
	navigate: vi.fn(),
	organization: {
		listUserInvitations: vi.fn(),
		acceptInvitation: vi.fn(),
		rejectInvitation: vi.fn(),
		list: vi.fn(),
	},
}));

vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ navigate }),
	useHydrated: () => true,
	Link: () => null,
}));
vi.mock("#/lib/auth-client", () => ({ authClient: { organization } }));
vi.mock("#/lib/replica", () => ({}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const user = { email: "person@example.com", emailVerified: true };
const invite = {
	id: "invite",
	email: user.email,
	organizationId: "one",
	organizationName: "Acme",
	role: "member",
	status: "pending",
	expiresAt: new Date(Date.now() + 60000).toISOString(),
};

afterEach(() => {
	cleanup();
	vi.resetAllMocks();
});

it("shows only current invitations for this address and opens the joined workspace", async () => {
	organization.listUserInvitations.mockResolvedValue({
		data: [
			invite,
			{ ...invite, id: "old", expiresAt: new Date(0).toISOString() },
			{ ...invite, id: "other", email: "other@example.com" },
			{ ...invite, id: "used", status: "accepted" },
		],
	});
	organization.acceptInvitation.mockResolvedValue({ error: null });
	organization.list.mockResolvedValue({ data: [{ id: "one", slug: "acme" }] });
	render(<PendingInvitations user={user} />);
	await screen.findByText("Acme");
	screen.getByText("Role: member");
	screen.getByRole("button", { name: "Decline" });
	fireEvent.click(screen.getByRole("button", { name: "Accept" }));
	expect(organization.acceptInvitation).toHaveBeenCalledWith({ invitationId: "invite" });
	await waitFor(() =>
		expect(navigate).toHaveBeenCalledWith({ to: "/$workspace", params: { workspace: "acme" } }),
	);
});

it("removes a declined invitation", async () => {
	organization.listUserInvitations.mockResolvedValue({ data: [invite] });
	organization.rejectInvitation.mockResolvedValue({ error: null });
	render(<PendingInvitations user={user} />);
	fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
	expect(organization.rejectInvitation).toHaveBeenCalledWith({ invitationId: "invite" });
	await waitFor(() => expect(screen.queryByText("Acme")).toBeNull());
});

it("renders nothing for an empty list", async () => {
	organization.listUserInvitations.mockResolvedValue({ data: [] });
	await act(async () => {
		render(<PendingInvitations user={user} />);
	});
	expect(organization.listUserInvitations).toHaveBeenCalledOnce();
	expect(document.body.textContent).toBe("");
});

it("does not fetch invitations for an unverified address", () => {
	const { container } = render(<PendingInvitations user={{ ...user, emailVerified: false }} />);
	expect(organization.listUserInvitations).not.toHaveBeenCalled();
	expect(container.firstChild).toBeNull();
});
