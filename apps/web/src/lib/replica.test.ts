import { afterEach, expect, it, vi } from "vitest";

vi.mock("@gateweave/track-sync-client", () => ({
	deleteIdbReplica: vi.fn(async () => {}),
	deleteIdbReplicas: vi.fn(async () => {}),
}));
vi.mock("./offline", () => ({ forgetAllWorkspaces: vi.fn(), forgetKnownWorkspace: vi.fn() }));
vi.mock("./push-device", () => ({ forgetPushHere: vi.fn(async () => {}) }));
vi.mock("./upload-outbox", () => ({
	deleteOutboxDatabase: vi.fn(async () => {}),
	uploadOutbox: () => ({ clear: async () => {} }),
}));

afterEach(() => {
	vi.unstubAllGlobals();
});

it("takes the unread count off the app's icon when the person signs out", async () => {
	const clearAppBadge = vi.fn(async () => {});
	vi.stubGlobal("navigator", { clearAppBadge });
	const { forgetEverything } = await import("./replica");
	await forgetEverything();
	expect(clearAppBadge).toHaveBeenCalledTimes(1);
});
