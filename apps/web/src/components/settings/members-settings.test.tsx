// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MembersSettings } from "./members-settings";

vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ invalidate: vi.fn() }),
	useNavigate: () => vi.fn(),
}));
vi.mock("#/components/verify-email", () => ({ VerifyEmailButton: () => null }));
const inviteMember = vi.hoisted(() => vi.fn());
vi.mock("#/lib/auth-client", () => ({ authClient: { organization: { inviteMember } } }));
vi.mock("#/components/workspace/context", () => ({
	isAdmin: () => true,
	useMyRole: () => "owner",
	useWorkspace: () => ({ id: "workspace-1", userId: "user-1", name: "Acme", slug: "acme" }),
}));

afterEach(cleanup);

it("offers the link alone once today's invitation emails are spent", () => {
	render(
		<MembersSettings
			members={[
				{
					memberId: "member-1",
					userId: "user-1",
					name: "Maya",
					email: "maya@example.com",
					image: null,
					role: "owner",
					joinedAt: 1,
				},
			]}
			invitations={[]}
			inviteByEmail={false}
			emailEnabled
			invitationEmailsSpent
			focusInvite={false}
		/>,
	);
	expect(screen.getByRole("button", { name: "Create invite link" })).toBeTruthy();
	expect(screen.queryByText(/Verify your email address/)).toBeNull();
});

it("resends an invitation once while the first press is still sending", async () => {
	let answer: (value: { data: object; error: null }) => void = () => {};
	inviteMember.mockReturnValue(new Promise((resolve) => (answer = resolve)));
	render(
		<MembersSettings
			members={[]}
			invitations={[
				{
					id: "invitation-1",
					email: "ada@example.com",
					role: "member",
					expiresAt: Date.now() + 86_400_000,
					invitedBy: "Maya",
				},
			]}
			inviteByEmail
			emailEnabled
			invitationEmailsSpent={false}
			focusInvite={false}
		/>,
	);
	expect(screen.getByText("Invited by Maya")).toBeTruthy();
	const button = screen.getByRole("button", { name: "Resend" });
	fireEvent.click(button);
	fireEvent.click(button);
	expect(inviteMember).toHaveBeenCalledTimes(1);
	expect(screen.getByRole("button", { name: "Resending…" }).hasAttribute("disabled")).toBe(true);
	answer({ data: {}, error: null });
	await waitFor(() => expect(screen.getByRole("button", { name: "Resend" })).toBeTruthy());
	expect(inviteMember).toHaveBeenCalledTimes(1);
});
