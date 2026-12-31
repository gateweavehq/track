import { afterEach, expect, it, vi } from "vitest";

const { env } = vi.hoisted(() => ({ env: {} as { PUSH_VAPID_KEY?: string } }));
vi.mock("cloudflare:workers", () => ({ env }));
vi.mock("../auth", () => ({ db: {}, getAuth: vi.fn() }));

import { pushKey, pushPublicKey } from "./index";

afterEach(() => vi.restoreAllMocks());

async function newSetting(): Promise<string> {
	const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
		"sign",
		"verify",
	]);
	return JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
}

it("reads the push key for the next request when the first one never finished", async () => {
	env.PUSH_VAPID_KEY = await newSetting();
	const importKey = vi.spyOn(crypto.subtle, "importKey");
	// A cancelled request's promise never settles.
	importKey.mockReturnValueOnce(new Promise<never>(() => {}));
	void pushKey();

	expect(await pushPublicKey()).toMatch(/^[\w-]{87}$/);
	// The finished key is kept.
	expect(await pushKey()).toBe(await pushKey());
	expect(importKey).toHaveBeenCalledTimes(2);
});

it("stays off for a setting that can't be read, and says so once", async () => {
	env.PUSH_VAPID_KEY = "not json";
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	expect(await pushKey()).toBeNull();
	expect(await pushKey()).toBeNull();
	expect(logged).toHaveBeenCalledTimes(1);
});
