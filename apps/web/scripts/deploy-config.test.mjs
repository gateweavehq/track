import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import keys from "../src/lib/turnstile-test-keys.json" with { type: "json" };
import { readDeployConfig } from "./deploy-config.mjs";
import { assertNoConfiguredTestKeys } from "./turnstile-test-keys.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));

test("the deploy preflight sees the selected environment's vars", () => {
	const staging = readDeployConfig(root, "staging");
	assert.equal(staging.vars.TURNSTILE_SITE_KEY, keys.alwaysPass.siteKey);
	assert.doesNotThrow(() => assertNoConfiguredTestKeys({ ...staging.vars }));

	const cloud = readDeployConfig(root, "cloud");
	assert.throws(() =>
		assertNoConfiguredTestKeys({
			...cloud.vars,
			TURNSTILE_SITE_KEY: keys.invisibleAlwaysPass.siteKey,
		}),
	);
});
