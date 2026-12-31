import { afterEach, expect, it, vi } from "vitest";
import { toBase64, webhookSealer } from "../src/webhook-secrets";

afterEach(() => vi.restoreAllMocks());

const newKey = () => toBase64(crypto.getRandomValues(new Uint8Array(32)));

it("seals for the next request when the one that first made the key never finished", async () => {
	const settings = { SECRETS_KEY: newKey(), SECRETS_KEY_PREVIOUS: newKey() };
	const importKey = vi.spyOn(crypto.subtle, "importKey");
	// A cancelled request's promises never settle: one for each of the two keys.
	importKey.mockReturnValueOnce(new Promise<never>(() => {}));
	importKey.mockReturnValueOnce(new Promise<never>(() => {}));
	void webhookSealer(settings, "ws-1");

	const sealer = await webhookSealer(settings, "ws-1");
	const sealed = await sealer?.seal("whsec_sample");
	expect(await sealer?.open(sealed ?? "")).toBe("whsec_sample");

	// The finished keys are kept.
	const made = importKey.mock.calls.length;
	expect((await webhookSealer(settings, "ws-1"))?.currentId).toBe(sealer?.currentId);
	expect(importKey).toHaveBeenCalledTimes(made);
});

it("makes a key again after a failed try", async () => {
	const settings = { SECRETS_KEY: newKey() };
	vi.spyOn(crypto.subtle, "importKey").mockRejectedValueOnce(new Error("no key"));
	await expect(webhookSealer(settings, "ws-1")).rejects.toThrow("no key");
	expect(await webhookSealer(settings, "ws-1")).not.toBeNull();
});
