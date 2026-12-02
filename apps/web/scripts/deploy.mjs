// Builds Track and deploys it to Cloudflare, with the D1 migrations applied before the new code
// goes live, so it never meets an old schema. The one exception is the very first deploy from
// the command line: the database does not exist until `wrangler deploy` creates it, so there the
// migrations follow. (The "Deploy to Cloudflare" button creates the database beforehand.)
//
// A first deploy also needs BETTER_AUTH_SECRET, which Wrangler only accepts for a new Worker as a
// file. Unless the button has set one, a random secret is generated for it and never shown.
//
// The R2 bucket for attached files is made here when it is missing: Wrangler creates resources
// for a new Worker, but not a bucket bound to a Worker that already exists.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bucketCreateArgs, bucketCreateOutcome } from "./bucket.mjs";
import { readDeployConfig } from "./deploy-config.mjs";
import { assertNoConfiguredTestKeys } from "./turnstile-test-keys.mjs";

const require = createRequire(import.meta.url);
// Wrangler runs from the repository root: wrangler.jsonc is there, and so is the build's pointer
// to its output (see rootDeployConfig in vite.config.ts), which Wrangler only follows from there.
const root = fileURLToPath(new URL("../../..", import.meta.url));

/** The script behind a package's command-line tool. */
function tool(pkg, bin) {
	const manifest = require.resolve(`${pkg}/package.json`);
	const { bin: bins } = require(manifest);
	return join(dirname(manifest), typeof bins === "string" ? bins : bins[bin]);
}

/** Runs a package's command-line tool with this Node, as a package script would. */
function run(pkg, bin, args, cwd) {
	execFileSync(process.execPath, [tool(pkg, bin), ...args], { cwd, stdio: "inherit" });
}

const wrangler = (args) => run("wrangler", "wrangler", args, root);

/** Runs Wrangler and returns what it prints, or throws with what it printed on failure. */
function ask(args) {
	const result = spawnSync(process.execPath, [tool("wrangler", "wrangler"), ...args], {
		cwd: root,
		encoding: "utf8",
	});
	if (result.status === 0) return result.stdout;
	const error = new Error(`wrangler ${args.join(" ")} failed:\n${result.stderr}`);
	error.stderr = result.stderr;
	throw error;
}

function databaseExists() {
	const config = readDeployConfig(root);
	const database = config.d1_databases.find(({ binding }) => binding === "DB");
	if (!database) throw new Error('wrangler.jsonc has no D1 database bound as "DB"');
	if (database.database_id) return true;
	const listed = JSON.parse(ask(["d1", "list", "--json"]));
	return listed.some(({ name }) => name === database.database_name);
}

function workerExists() {
	try {
		ask(["secret", "list", "--format", "json"]);
		return true;
	} catch (error) {
		// Anything else, such as a network error, stops the deploy rather than replace a secret.
		if (/Worker ".+" not found/.test(error.stderr ?? "")) return false;
		throw error;
	}
}

const migrate = () => wrangler(["d1", "migrations", "apply", "DB", "--remote"]);

function ensureBucket() {
	const config = readDeployConfig(root);
	const bucket = config.r2_buckets.find(({ binding }) => binding === "FILES");
	// Without the binding, Track runs with attachments off.
	if (!bucket?.bucket_name) return;
	try {
		ask(bucketCreateArgs(bucket));
		console.log(`Created the R2 bucket ${bucket.bucket_name} for attached files.`);
	} catch (error) {
		const outcome = bucketCreateOutcome(error.stderr ?? "");
		if (outcome === "exists") return;
		if (outcome === "no-access") {
			console.warn(
				`This API token may not manage R2, so the bucket ${bucket.bucket_name} was not checked. ` +
					"If it is missing, the deploy fails; create it, or give the token R2 access.",
			);
			return;
		}
		if (outcome === "r2-off") {
			throw new Error(
				"R2 is off in this Cloudflare account. Turn it on in the dashboard (R2 Object Storage), " +
					"or delete the r2_buckets lines in wrangler.jsonc to run without attachments.",
			);
		}
		throw error;
	}
}

// Only the selected Wrangler environment's vars are uploaded by this deploy. Process env is not
// allowed to mask them, nor to spoof the environment markers.
assertNoConfiguredTestKeys(readDeployConfig(root).vars ?? {});
// The mode the Worker reads decides whether Turnstile's test keys may pass, and anything but an
// explicit local or staging mode is production to it. A cloud deploy whose variable is missing
// or mistyped fails closed at runtime either way, but then the deployment answers as production
// while its operator believes otherwise — stop it here instead.
if (
	process.env.CLOUDFLARE_ENV === "cloud" &&
	readDeployConfig(root).vars?.GATEWEAVE_ENVIRONMENT !== "cloud"
) {
	throw new Error('The cloud deploy must set GATEWEAVE_ENVIRONMENT to "cloud" in wrangler.jsonc');
}
run("vite", "vite", ["build"]);
ensureBucket();
const exists = databaseExists();
if (exists) migrate();
if (workerExists()) {
	wrangler(["deploy"]);
} else {
	const directory = mkdtempSync(join(tmpdir(), "track-deploy-"));
	const secrets = join(directory, "secrets.json");
	try {
		const secret = randomBytes(32).toString("base64");
		writeFileSync(secrets, JSON.stringify({ BETTER_AUTH_SECRET: secret }), { mode: 0o600 });
		wrangler(["deploy", "--secrets-file", secrets]);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}
if (!exists) migrate();
