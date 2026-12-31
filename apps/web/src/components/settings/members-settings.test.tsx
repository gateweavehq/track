// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MembersSettings } from "./members-settings";

vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ invalidate: vi.fn() }),
	useNavigate: () => vi.fn(),
}));
vi.mock("#/components/verify-email", () => ({ VerifyEmailButton: () => null }));
vi.mock("#/lib/auth-client", () => ({ authClient: {} }));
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
