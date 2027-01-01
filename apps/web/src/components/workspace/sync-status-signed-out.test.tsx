// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SyncGate } from "./sync-status";

afterEach(cleanup);

vi.mock("@gateweave/track-sync-client/react", async (original) => ({
	...(await original<typeof import("@gateweave/track-sync-client/react")>()),
	useSyncStatus: () => ({ connection: "unauthorized", loaded: true, pending: 0 }),
	useSyncClient: () => ({ close: async () => {}, getPending: () => [] }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: unknown }) => children,
}));

it("forgets the remembered workspaces when the server ends the session, and says so", () => {
	localStorage.setItem(
		"track:workspaces",
		JSON.stringify({ userId: "person", workspaces: { acme: { id: "one" } }, last: "acme" }),
	);
	const page = render(<SyncGate storageKey="person:one">Workspace</SyncGate>);
	expect(page.getByText("Your session has ended")).toBeTruthy();
	expect(localStorage.getItem("track:workspaces")).toBeNull();
});
