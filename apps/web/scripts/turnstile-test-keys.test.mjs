import assert from "node:assert/strict";
import test from "node:test";
import { assertNoConfiguredTestKeys } from "./turnstile-test-keys.mjs";

const passSite = "1x00000000000000000000AA";
const passSecret = "1x0000000000000000000000000000000AA";

test("refuses visible test keys without printing them", () => {
	assert.throws(
		() => assertNoConfiguredTestKeys({ TURNSTILE_SITE_KEY: passSite }),
		(error) => error.message.includes("TURNSTILE_SITE_KEY") && !error.message.includes(passSite),
	);
	assert.throws(
		() => assertNoConfiguredTestKeys({ TURNSTILE_SECRET_KEY: passSecret }),
		(error) =>
			error.message.includes("TURNSTILE_SECRET_KEY") && !error.message.includes(passSecret),
	);
	assert.throws(
		() => assertNoConfiguredTestKeys({ TURNSTILE_SITE_KEY: "3x00000000000000000000FF" }),
		(error) => error.message.includes("TURNSTILE_SITE_KEY") && !error.message.includes("3x000"),
	);
});

test("accepts real keys and unset optional keys", () => {
	assertNoConfiguredTestKeys({
		TURNSTILE_SITE_KEY: "0x4AAAAAAB1234567890abcd",
		TURNSTILE_SECRET_KEY: "real-secret",
		OTHER: undefined,
	});
});
