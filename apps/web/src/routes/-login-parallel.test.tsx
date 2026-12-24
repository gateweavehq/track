// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";

// The login page's two reads answer different questions, but they used to run one after the
// other because a loader only starts when beforeLoad has finished: the session round trip, and
// only then the auth options. beforeLoad now starts the options first and the session check
// second, so both are on the wire together. This test pins the order: when the session answer
// is still outstanding, the options request must already have started.

const state = vi.hoisted(() => ({
	order: [] as string[],
	sessionRelease: null as null | (() => void),
}));

vi.mock("#/lib/session", () => ({
	getSession: vi.fn(
		() =>
			new Promise((resolve) => {
				state.order.push("session-start");
				state.sessionRelease = () => {
					state.order.push("session-end");
					resolve(null);
				};
			}),
	),
	getAuthOptions: vi.fn(async () => {
		state.order.push("options-start");
		return {
			github: false,
			oidc: null,
			email: true,
			demo: false,
			signUpClosed: false,
			askForAccess: null,
		};
	}),
}));
vi.mock("#/lib/auth-client", () => ({
	authClient: {},
	inAuthorizationFlow: () => false,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => {
	const original = await importOriginal<typeof import("@tanstack/react-router")>();
	return {
		...original,
		createFileRoute: () => (options: object) => options,
	};
});

import { Route } from "./login";

const beforeLoad = (Route as unknown as { beforeLoad: (args: unknown) => Promise<unknown> })
	.beforeLoad;
const loader = (Route as unknown as { loader: (args: unknown) => Promise<unknown> }).loader;

it("starts the auth options request before the session answer arrives", async () => {
	state.order = [];
	const pending = beforeLoad({
		search: {},
		location: { searchStr: "", href: "/login" },
	});
	// The session promise is pending; both requests must already be on the wire.
	await new Promise((resolve) => setTimeout(resolve, 10));
	expect(state.order).toContain("options-start");
	expect(state.order.indexOf("options-start")).toBeLessThan(
		state.order.indexOf("session-end") === -1 ? Infinity : state.order.indexOf("session-end"),
	);
	state.sessionRelease?.();
	const context = await pending;
	const options = await loader({ context });
	expect(options).toMatchObject({ email: true });
});
