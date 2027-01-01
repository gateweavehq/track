// Stops a release of Gateweave Cloud's production before anything changes when a Turnstile key is
// missing: without both, the public request forms are off. It reads names only, never values.
// Published test keys are refused elsewhere: a visible one by deploy-config.mjs, a secret one by the
// Worker itself, because Cloudflare does not give a secret back. Self-hosters' deploys and staging
// don't run this.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * The names of the missing keys. `run` lists the Worker's secrets, `vars` are the environment's
 * plain-text variables: the site key is public, so it may be one of those. The secret key may not.
 */
export function checkProductionTurnstile({ run, vars }) {
	const { status, stdout, stderr } = run();
	let secrets = [];
	if (status === 0) {
		secrets = JSON.parse(stdout).map(({ name }) => name);
	} else if (!/Worker "[^"]+"( \(env: [^)]+\))? not found/.test(stderr ?? "")) {
		// A check that cannot look must not pass.
		throw new Error(`Could not list the Worker's secrets:\n${stderr}`);
	}
	const names = new Set(secrets);
	if (vars?.TURNSTILE_SITE_KEY) names.add("TURNSTILE_SITE_KEY");
	return ["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"].filter((name) => !names.has(name));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const root = fileURLToPath(new URL("..", import.meta.url));
	// Wrangler is the app's dependency, not the root's.
	const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
	const manifest = require.resolve("wrangler/package.json");
	const { bin } = require(manifest);
	const wrangler = join(dirname(manifest), typeof bin === "string" ? bin : bin.wrangler);
	const { unstable_readConfig } = require("wrangler");
	const config = unstable_readConfig(
		{ config: join(root, "wrangler.jsonc"), env: "cloud" },
		{ hideWarnings: true },
	);
	const missing = checkProductionTurnstile({
		vars: config.vars,
		run: () =>
			spawnSync(
				process.execPath,
				[wrangler, "secret", "list", "--env", "cloud", "--format", "json"],
				{ cwd: root, encoding: "utf8" },
			),
	});
	if (missing.length > 0) {
		console.error(
			`This release is stopped: the Worker "${config.name}" lacks ${missing.join(", ")}. ` +
				"Set each with `bun run wrangler secret put <NAME> --env cloud`, then run the release " +
				"again. Nothing was migrated or deployed.",
		);
		process.exit(1);
	}
	console.log(`The Worker "${config.name}" has both Turnstile keys.`);
}
