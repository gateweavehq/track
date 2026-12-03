import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import keys from "../src/lib/turnstile-test-keys.json" with { type: "json" };
import { readDeployConfig } from "./deploy-config.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));

function fixture(t, cloudVars) {
	const directory = mkdtempSync(join(tmpdir(), "track-deploy-config-"));
	const file = join(directory, "wrangler.jsonc");
	t.after(() => {
		unlinkSync(file);
		rmdirSync(directory);
	});
	writeFileSync(
		file,
		JSON.stringify({
			name: "track-fixture",
			compatibility_date: "2026-01-01",
			vars: { GATEWEAVE_ENVIRONMENT: "cloud" },
			env: { cloud: { vars: cloudVars } },
		}),
	);
	return directory;
}

test("the deploy preflight accepts the repository's staging and cloud settings", () => {
	const staging = readDeployConfig(root, "staging");
	assert.equal(staging.vars.TURNSTILE_SITE_KEY, keys.alwaysPass.siteKey);

	const cloud = readDeployConfig(root, "cloud");
	assert.equal(cloud.vars.GATEWEAVE_ENVIRONMENT, "cloud");
});

test("the cloud deploy refuses a test key from the selected Wrangler environment", (t) => {
	const directory = fixture(t, {
		GATEWEAVE_ENVIRONMENT: "cloud",
		TURNSTILE_SITE_KEY: keys.invisibleAlwaysPass.siteKey,
	});
	assert.throws(() => readDeployConfig(directory, "cloud"), {
		message: "Production Turnstile uses a published test key: TURNSTILE_SITE_KEY",
	});
});

test("the cloud deploy requires its own cloud marker", (t) => {
	for (const marker of [undefined, "staging", "unexpected"]) {
		const directory = fixture(t, { GATEWEAVE_ENVIRONMENT: marker });
		assert.throws(() => readDeployConfig(directory, "cloud"), {
			message: 'The cloud deploy must set GATEWEAVE_ENVIRONMENT to "cloud" in wrangler.jsonc',
		});
	}
});
