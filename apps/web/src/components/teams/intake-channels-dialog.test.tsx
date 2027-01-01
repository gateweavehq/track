// @vitest-environment happy-dom
import type { Team } from "@gateweave/track-protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IntakeChannelsDialog } from "./intake-channels-dialog";

const mutations: { resolve: (version: number) => void; reject: (error: unknown) => void }[] = [];
const mutate = vi.fn(
	() =>
		new Promise<number>((resolve, reject) => {
			mutations.push({ resolve, reject });
		}),
);
vi.mock("@gateweave/track-sync-client/react", () => ({ useSyncClient: () => ({ mutate }) }));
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
	mutations.length = 0;
	mutate.mockClear();
	options = { forms: true, emailDomain: "requests.example.com" };
});

const team = {
	id: "team-1",
	name: "Engineering",
	intakeForm: false,
	intakeEmail: false,
	intakeFollowers: ["user-1"],
} as Team;

const on = {
	...team,
	intakeForm: true,
	intakeEmail: false,
	updatedAt: 10,
} as Team;

const formKey = "f".repeat(32);
const renewedKey = "a".repeat(32);

/** Asks for a new link, and says yes to the question. */
async function renew() {
	fireEvent.click(screen.getByRole("button", { name: "New link" }));
	const question = await screen.findByRole("dialog", { name: "Replace the form link?" });
	fireEvent.click(within(question).getByRole("button", { name: "New link" }));
}

it("asks before a link is replaced or turned off, and changes nothing on Cancel", async () => {
	render(<IntakeChannelsDialog team={on} onClose={() => {}} />);
	for (const [press, title] of [
		["New link", "Replace the form link?"],
		["Turn off", "Turn off the form link?"],
	] as const) {
		fireEvent.click(screen.getByRole("button", { name: press }));
		const question = await screen.findByRole("dialog", { name: title });
		expect(question.textContent).toContain("never comes back");
		fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("dialog", { name: title })).toBeNull());
	}
	expect(mutate).not.toHaveBeenCalled();
});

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

it("offers nothing while the mutation's acknowledgement is outstanding", async () => {
	const { rerender } = render(<IntakeChannelsDialog team={on} onClose={() => {}} />);
	reads[0]?.resolve({ formKey, emailKey: null });
	expect(await screen.findByLabelText("Form link")).toBeTruthy();

	// Renew. The replica moves on optimistically; no read runs while the mutation is
	// unacknowledged, because one could still answer with the prior value — the very one the
	// mutation retires.
	await renew();
	expect(mutate).toHaveBeenCalledOnce();
	rerender(<IntakeChannelsDialog team={{ ...on, updatedAt: 20 }} onClose={() => {}} />);
	expect(screen.queryByLabelText("Form link")).toBeNull();
	const before = reads.length;
	await waitFor(() => expect(reads.length).toBe(before), { timeout: 200 }).catch(() => {});

	// Only once the server has acknowledged the mutation does a fresh read run, and only its
	// value appears.
	mutations[0]?.resolve(42);
	await waitFor(() => expect(reads.length).toBeGreaterThan(before));
	reads[reads.length - 1]?.resolve({ formKey: renewedKey, emailKey: null });
	const fresh = await screen.findByLabelText("Form link");
	expect((fresh as HTMLInputElement).value).toContain(renewedKey);
});

it("reads again when the server refuses the change, since nothing was retired", async () => {
	const { rerender } = render(<IntakeChannelsDialog team={on} onClose={() => {}} />);
	reads[0]?.resolve({ formKey, emailKey: null });
	expect(await screen.findByLabelText("Form link")).toBeTruthy();

	await renew();
	rerender(<IntakeChannelsDialog team={{ ...on, updatedAt: 20 }} onClose={() => {}} />);
	expect(screen.queryByLabelText("Form link")).toBeNull();

	// A refusal retires nothing: the rollback brings the team back, and the next read shows
	// the still-valid value again.
	const count = reads.length;
	mutations[0]?.reject(new Error("refused"));
	rerender(<IntakeChannelsDialog team={on} onClose={() => {}} />);
	await waitFor(() => expect(reads.length).toBeGreaterThan(count));
	reads[reads.length - 1]?.resolve({ formKey, emailKey: null });
	const back = await screen.findByLabelText("Form link");
	expect((back as HTMLInputElement).value).toContain(formKey);
});

it("keeps nothing on offer while a second change supersedes the first", async () => {
	const { rerender } = render(<IntakeChannelsDialog team={on} onClose={() => {}} />);
	reads[0]?.resolve({ formKey, emailKey: null });
	expect(await screen.findByLabelText("Form link")).toBeTruthy();

	// Two changes in flight at once: the first acknowledgement alone re-enables nothing,
	// because the second mutation can still be retiring keys.
	await renew();
	rerender(<IntakeChannelsDialog team={{ ...on, updatedAt: 20 }} onClose={() => {}} />);
	await renew();
	rerender(<IntakeChannelsDialog team={{ ...on, updatedAt: 30 }} onClose={() => {}} />);
	const count = reads.length;
	mutations[0]?.resolve(42);
	// One acknowledgement of two settles nothing: nothing is read, nothing is offered.
	await waitFor(() => expect(reads.length).toBeGreaterThan(count), { timeout: 200 }).then(
		() => expect.unreachable(),
		() => {},
	);
	expect(screen.queryByLabelText("Form link")).toBeNull();

	mutations[1]?.resolve(43);
	await waitFor(() => expect(reads.length).toBeGreaterThan(count));
	reads[reads.length - 1]?.resolve({ formKey: renewedKey, emailKey: null });
	const fresh = await screen.findByLabelText("Form link");
	expect((fresh as HTMLInputElement).value).toContain(renewedKey);
});
