// @vitest-environment happy-dom
import type { Team } from "@gateweave/track-protocol";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IntakeChannelsDialog } from "./intake-channels-dialog";

vi.mock("@gateweave/track-sync-client/react", () => ({ useSyncClient: () => ({}) }));
vi.mock("#/components/workspace/context", () => ({ useWorkspace: () => ({ id: "workspace-1" }) }));
vi.mock("#/lib/queries", () => ({ useTeams: () => [] }));
vi.mock("#/lib/intake-keys", () => ({ readIntakeKeys: async () => null }));
vi.mock("#/lib/intake", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getIntakeOptions: async () => ({ forms: false, emailDomain: null }),
}));

afterEach(cleanup);

const team = {
	id: "team-1",
	name: "Engineering",
	intakeForm: false,
	intakeEmail: false,
} as Team;

it("tells an admin why a form cannot turn on without Turnstile keys", async () => {
	render(<IntakeChannelsDialog team={team} onClose={() => {}} />);
	expect(await screen.findByText(/TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY/)).toBeTruthy();
});
