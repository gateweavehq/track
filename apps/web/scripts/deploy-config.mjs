// Reads the same Wrangler environment a deploy selects through CLOUDFLARE_ENV.
import { join } from "node:path";
import { unstable_readConfig } from "wrangler";
import { assertNoConfiguredTestKeys } from "./turnstile-test-keys.mjs";

export function readDeployConfig(root, environment = process.env.CLOUDFLARE_ENV) {
	const options = { config: join(root, "wrangler.jsonc") };
	if (environment) options.env = environment;
	const config = unstable_readConfig(options, { hideWarnings: true });
	// Wrangler uploads the selected environment's vars. Process values cannot mask them.
	const vars = config.vars ?? {};
	assertNoConfiguredTestKeys(vars);
	if (environment === "cloud" && vars.GATEWEAVE_ENVIRONMENT !== "cloud") {
		throw new Error('The cloud deploy must set GATEWEAVE_ENVIRONMENT to "cloud" in wrangler.jsonc');
	}
	return config;
}
