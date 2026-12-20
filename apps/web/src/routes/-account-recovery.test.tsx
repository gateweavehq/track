// @vitest-environment happy-dom
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Route as forgotPassword } from "./forgot-password";
import { Route as login } from "./login";

const { reset, signUp } = vi.hoisted(() => ({ reset: vi.fn(), signUp: vi.fn() }));

vi.mock("#/lib/auth-client", () => ({
	authClient: { requestPasswordReset: reset, signUp: { email: signUp } },
	inAuthorizationFlow: () => false,
}));
vi.mock("#/lib/session", () => ({
	getSession: async () => null,
	getAuthOptions: async () => ({ email: true, github: true, signUpClosed: true }),
}));

// Use the two real pages and their links, without loading the signed-in route tree.
function open(path: string) {
	const root = createRootRoute();
	const routes = [
		login.update({ path: "/login", getParentRoute: () => root } as never),
		forgotPassword.update({ path: "/forgot-password", getParentRoute: () => root } as never),
	];
	const history = createMemoryHistory({ initialEntries: [path] });
	const router = createRouter({ routeTree: root.addChildren(routes), history });
	render(<RouterProvider router={router} />);
	return history;
}

afterEach(() => {
	cleanup();
	vi.resetAllMocks();
});

function formOf(input: HTMLElement) {
	const form = input.closest("form");
	if (!form) throw new Error("Expected an account form");
	return form;
}

it("uses the current email for the ordinary recovery link before sign-in", async () => {
	const history = open("/login");
	const email = await screen.findByLabelText("Email");
	fireEvent.change(email, { target: { value: "edited@example.test" } });
	fireEvent.click(screen.getByRole("link", { name: "Forgot password?" }));
	await screen.findByRole("button", { name: "Send reset link" });
	expect(history.location.href).toBe("/forgot-password");
	expect(screen.getByLabelText<HTMLInputElement>("Email").value).toBe("edited@example.test");
});

it("recovers with the edited address after a refusal without adding it to the URL", async () => {
	signUp.mockResolvedValue({ error: { code: "SIGN_UP_CLOSED" } });
	const history = open("/login?mode=sign-up&email=before%40example.test");
	const email = await screen.findByLabelText<HTMLInputElement>("Email");
	expect(email.value).toBe("before@example.test");
	// Some password managers update the input without dispatching a change event.
	email.value = "after@example.test";
	fireEvent.submit(formOf(email));
	const alert = await screen.findByRole("alert");
	expect(alert.textContent).not.toContain("If GitHub chose");
	fireEvent.click(screen.getByRole("link", { name: "Reset your Track password" }));
	await screen.findByRole("button", { name: "Send reset link" });
	expect(history.location.href).toBe("/forgot-password");
	expect(screen.getByLabelText<HTMLInputElement>("Email").value).toBe("after@example.test");
});

it("sends one request at a time and allows a retry after an interrupted reset", async () => {
	const first = Promise.withResolvers<never>();
	reset.mockReturnValueOnce(first.promise).mockResolvedValue({ error: null });
	open("/forgot-password");
	const email = await screen.findByLabelText("Email");
	fireEvent.change(email, { target: { value: "member@example.test" } });
	const form = formOf(email);
	const button = screen.getByRole<HTMLButtonElement>("button", { name: "Send reset link" });
	fireEvent.submit(form);
	fireEvent.submit(form);
	expect(reset).toHaveBeenCalledTimes(1);
	expect(button.disabled).toBe(true);
	first.reject(new Error("offline"));
	expect((await screen.findByRole("alert")).textContent).toContain("try again");
	await waitFor(() => expect(button.disabled).toBe(false));
	fireEvent.click(button);
	await screen.findByRole("heading", { name: "Check your email" });
	expect(reset).toHaveBeenCalledTimes(2);
	expect(reset).toHaveBeenLastCalledWith({
		email: "member@example.test",
		redirectTo: "/reset-password",
	});
});
