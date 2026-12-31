import { afterEach, describe, expect, it, vi } from "vitest";
import { authClient, fetchOrAnswer, NOT_SENT } from "./auth-client";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("the auth client, when a request does not reach the server", () => {
	it("answers sign-in with an error the page shows, instead of throwing past it", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		// Before, this threw, and the sign-in page that waits for `error` stayed busy with nothing said.
		const result = await authClient.signIn.email({ email: "a@example.test", password: "x" });
		expect(result.data).toBeNull();
		expect(result.error?.status).toBe(503);
		expect(result.error?.message).toBe(NOT_SENT);
	});

	it("answers sign-out the same way, so the page can say it failed", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		const result = await authClient.signOut();
		expect(result.error?.message).toBe(NOT_SENT);
	});

	it("still passes on what the server says", async () => {
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValue(
					Response.json(
						{ code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" },
						{ status: 401 },
					),
				),
		);
		const result = await authClient.signIn.email({ email: "a@example.test", password: "x" });
		expect(result.error?.status).toBe(401);
		expect(result.error?.message).toBe("Invalid email or password");
	});

	it("throws a request the page called off itself", async () => {
		const stop = new AbortController();
		stop.abort();
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("Aborted", "AbortError")));
		await expect(fetchOrAnswer("http://localhost/x", { signal: stop.signal })).rejects.toThrow(
			"Aborted",
		);
	});
});
