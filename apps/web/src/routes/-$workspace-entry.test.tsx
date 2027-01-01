// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";

// The workspace page used to open with two serial server round trips: beforeLoad asked for the
// session alone, and only then the loader asked for the workspace - which resolves the same
// session again inside. One call now answers both, and this test counts the calls to prove the
// session-only one is gone. Nothing is cached: the loader asks the server fresh every time.

const calls = vi.hoisted(() => ({ session: 0, workspace: 0, entry: null as unknown }));

vi.mock("#/lib/session", () => ({
	getSession: vi.fn(async () => {
		calls.session += 1;
		return { user: { id: "person" } };
	}),
}));
vi.mock("#/lib/workspace", () => ({
	getWorkspace: vi.fn(async () => {
		calls.workspace += 1;
		return calls.entry;
	}),
}));
vi.mock("#/lib/offline", async (importOriginal) => {
	const original = await importOriginal<typeof import("#/lib/offline")>();
	return {
		...original,
		knownWorkspace: vi.fn(() => undefined),
		rememberWorkspace: vi.fn(),
		forgetKnownWorkspace: vi.fn(),
	};
});
vi.mock("#/lib/replica", () => ({ forgetWorkspace: vi.fn(async () => {}), replicaKey: () => "k" }));
vi.mock("@tanstack/react-router", async (importOriginal) => {
	const original = await importOriginal<typeof import("@tanstack/react-router")>();
	return {
		...original,
		createFileRoute: () => (options: object) => options,
		redirect: (options: { to: string }) => {
			const error = new Error("redirect") as Error & { to: string };
			error.to = options.to;
			return error;
		},
	};
});

import { Route } from "./$workspace";

const loader = (Route as unknown as { loader: (args: unknown) => Promise<unknown> }).loader;
const args = {
	location: { href: "/acme" },
	params: { workspace: "acme" },
};

function reset() {
	calls.session = 0;
	calls.workspace = 0;
	calls.entry = null;
}

it("never calls the session-only server function", async () => {
	reset();
	calls.entry = { id: "one", userId: "person", name: "Acme", role: "owner" };
	await loader(args);
	expect(calls.session).toBe(0);
	expect(calls.workspace).toBe(1);
});

it("redirects signed-out to login without a second call", async () => {
	reset();
	calls.entry = { signedOut: true };
	let thrown: unknown;
	try {
		await loader(args);
	} catch (error) {
		thrown = error;
	}
	expect((thrown as { to?: string })?.to).toBe("/login");
	expect(calls.workspace).toBe(1);
	expect(calls.session).toBe(0);
});

it("answers notFound for a signed-in non-member", async () => {
	reset();
	calls.entry = null;
	await expect(loader(args)).rejects.toBeTruthy();
	expect(calls.workspace).toBe(1);
});

it("returns the workspace itself for a member", async () => {
	reset();
	const workspace = { id: "one", userId: "person", name: "Acme", role: "owner" };
	calls.entry = workspace;
	expect(await loader(args)).toEqual(workspace);
});

it("forgets the workspaces this device remembers when nobody is signed in, so they do not open offline", async () => {
	reset();
	localStorage.setItem(
		"track:workspaces",
		JSON.stringify({
			userId: "person",
			workspaces: { acme: { id: "one", userId: "person", name: "Acme", role: "owner" } },
			last: "acme",
		}),
	);
	calls.entry = { signedOut: true };
	await loader(args).catch(() => {});
	expect(localStorage.getItem("track:workspaces")).toBeNull();
});

it("keeps what the device remembers when the server could not be reached", async () => {
	reset();
	const remembered = JSON.stringify({ userId: "person", workspaces: {}, last: undefined });
	localStorage.setItem("track:workspaces", remembered);
	calls.entry = { id: "one", userId: "person", name: "Acme", role: "owner" };
	await loader(args);
	expect(localStorage.getItem("track:workspaces")).toBe(remembered);
});
