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
		() => assertNoConfiguredTestKeys({ TURNSTILE_SECRET_KEY: passSite }),
		(error) => error.message.includes("TURNSTILE_SECRET_KEY") && !error.message.includes(passSite),
	);
	assert.throws(
		() => assertNoConfiguredTestKeys({ TURNSTILE_SECRET_KEY: passSecret }),
		(error) =>
			error.message.includes("TURNSTILE_SECRET_KEY") && !error.message.includes(passSecret),
	);
	for (const siteKey of [
		"3x00000000000000000000FF",
		"1x00000000000000000000BB",
		"2x00000000000000000000BB",
	]) {
		assert.throws(
			() => assertNoConfiguredTestKeys({ TURNSTILE_SITE_KEY: siteKey }),
			(error) => error.message.includes("TURNSTILE_SITE_KEY") && !error.message.includes(siteKey),
		);
	}
});

test("allows only an explicitly local or staging environment", () => {
	for (const marker of [{ GATEWEAVE_ENVIRONMENT: "staging" }, { GATEWEAVE_ENVIRONMENT: "local" }]) {
		assertNoConfiguredTestKeys({
			...marker,
			TURNSTILE_SITE_KEY: passSite,
			TURNSTILE_SECRET_KEY: passSecret,
		});
	}
	// An unset or unknown mode is production: no test key may ship in it.
	for (const marker of [{}, { GATEWEAVE_ENVIRONMENT: "cluod" }, { TURNSTILE_TEST_MODE: "1" }]) {
		assert.throws(() =>
			assertNoConfiguredTestKeys({
				...marker,
				TURNSTILE_SITE_KEY: passSite,
			}),
		);
	}
});

test("accepts real keys and unset optional keys", () => {
	assertNoConfiguredTestKeys({
		TURNSTILE_SITE_KEY: "0x4AAAAAAB1234567890abcd",
		TURNSTILE_SECRET_KEY: "real-secret",
		OTHER: undefined,
	});
});
