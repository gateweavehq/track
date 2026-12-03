// @vitest-environment happy-dom
import type { Team } from "@gateweave/track-protocol";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IntakeChannelsDialog } from "./intake-channels-dialog";

vi.mock("@gateweave/track-sync-client/react", () => ({ useSyncClient: () => ({}) }));
vi.mock("#/components/workspace/context", () => ({ useWorkspace: () => ({ id: "workspace-1" }) }));
vi.mock("#/lib/queries", () => ({ useTeams: () => [] }));

type Keys = { formKey: string | null; emailKey: string | null } | null;
const reads: { resolve: (keys: Keys) => void }[] = [];
vi.mock("#/lib/intake-keys", () => ({
	readIntakeKeys: () =>
		new Promise<Keys>((resolve) => {
			reads.push({ resolve });
		}),
}));
let options = { forms: true, emailDomain: "requests.example.com" as string | null };
vi.mock("#/lib/intake", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getIntakeOptions: async () => options,
}));

afterEach(() => {
	cleanup();
	reads.length = 0;
	options = { forms: true, emailDomain: "requests.example.com" };
});

const team = {
	id: "team-1",
	name: "Engineering",
	intakeForm: false,
	intakeEmail: false,
} as Team;

const on = {
	...team,
	intakeForm: true,
	intakeEmail: false,
	updatedAt: 10,
} as Team;

const formKey = "f".repeat(32);
const renewedKey = "a".repeat(32);

it("tells an admin why a form cannot turn on without Turnstile keys", async () => {
	options = { forms: false, emailDomain: null };
	render(<IntakeChannelsDialog team={team} onClose={() => {}} />);
	expect(await screen.findByText(/forms until its admin sets Turnstile/)).toBeTruthy();
});

it("never offers a retired link while the read after a change is in flight", async () => {
	const { rerender } = render(<IntakeChannelsDialog team={on} onClose={() => {}} />);
	reads[0]?.resolve({ formKey, emailKey: null });
	const link = await screen.findByLabelText("Form link");
	expect((link as HTMLInputElement).value).toContain(formKey);

	// Renewed: the flag stays on but the team's revision moves. While the new read is in
	// flight, the retired link is not offered — however long the network takes.
	rerender(<IntakeChannelsDialog team={{ ...on, updatedAt: 20 }} onClose={() => {}} />);
	expect(screen.queryByLabelText("Form link")).toBeNull();
	reads[1]?.resolve({ formKey: renewedKey, emailKey: null });
	const fresh = await screen.findByLabelText("Form link");
	expect((fresh as HTMLInputElement).value).toContain(renewedKey);
});

it("offers nothing once the form is off, even before the next read lands", async () => {
	const { rerender } = render(<IntakeChannelsDialog team={on} onClose={() => {}} />);
	reads[0]?.resolve({ formKey, emailKey: null });
	expect(await screen.findByLabelText("Form link")).toBeTruthy();

	// Turned off, the value goes at once — a read still in flight cannot bring it back.
	rerender(
		<IntakeChannelsDialog team={{ ...on, intakeForm: false, updatedAt: 20 }} onClose={() => {}} />,
	);
	expect(screen.queryByLabelText("Form link")).toBeNull();
	reads[1]?.resolve({ formKey, emailKey: null });
	expect(screen.queryByLabelText("Form link")).toBeNull();
});

it("drops a read that lands after the team changed again", async () => {
	const { rerender } = render(<IntakeChannelsDialog team={on} onClose={() => {}} />);
	// The first read is slow; the team moves on before it lands.
	rerender(<IntakeChannelsDialog team={{ ...on, updatedAt: 20 }} onClose={() => {}} />);
	reads[0]?.resolve({ formKey, emailKey: null });
	expect(screen.queryByLabelText("Form link")).toBeNull();
	// Only the read bound to the current revision is shown.
	reads[1]?.resolve({ formKey: renewedKey, emailKey: null });
	const fresh = await screen.findByLabelText("Form link");
	expect((fresh as HTMLInputElement).value).toContain(renewedKey);
});
