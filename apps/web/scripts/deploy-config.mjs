// Reads the same Wrangler environment a deploy selects through CLOUDFLARE_ENV.
import { join } from "node:path";
import { unstable_readConfig } from "wrangler";

export function readDeployConfig(root, environment = process.env.CLOUDFLARE_ENV) {
	const options = { config: join(root, "wrangler.jsonc") };
	if (environment) options.env = environment;
	return unstable_readConfig(options, { hideWarnings: true });
}
