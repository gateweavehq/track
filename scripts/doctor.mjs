// Checks the local toolchain and setup, and says how to fix anything missing. Changes nothing.
// Run with `bun run doctor`, or `node scripts/doctor.mjs` if Bun itself is the problem.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const web = join(root, "apps", "web");
const failures = [];

const turnstileTestKeys = JSON.parse(
	readFileSync(join(web, "src", "lib", "turnstile-test-keys.json"), "utf8"),
);

function pass(message) {
	console.log(`  ok    ${message}`);
}

function warn(message, hint) {
	console.log(`  warn  ${message}\n        ${hint}`);
}

function fail(message, fix) {
	console.log(`  FAIL  ${message}\n        ${fix}`);
	failures.push(message);
}

console.log("Toolchain");

const wantedNode = readFileSync(join(root, ".node-version"), "utf8").trim();
const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor < 22) {
	fail(`Node.js ${process.versions.node} is too old`, `Install Node.js ${wantedNode}.`);
} else if (String(nodeMajor) !== wantedNode) {
	warn(`Node.js ${process.versions.node}`, `CI uses Node.js ${wantedNode}; 22+ works.`);
} else {
	pass(`Node.js ${process.versions.node}`);
}

// Package scripts call Bun through the system shell, so check it the same way.
const wantedBun = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).packageManager.split(
	"@",
)[1];
const bun = spawnSync("bun --version", { shell: true, encoding: "utf8" });
const bunVersion = bun.status === 0 ? bun.stdout.trim() : null;
if (!bunVersion) {
	fail(
		"Bun cannot be run from a shell, which package scripts need",
		`Install Bun ${wantedBun}: https://bun.com/docs/installation`,
	);
} else if (bunVersion !== wantedBun) {
	fail(
		`Bun ${bunVersion}`,
		`This repository uses Bun ${wantedBun}: https://bun.com/docs/installation`,
	);
} else {
	pass(`Bun ${bunVersion}`);
}

console.log("\nProject");

if (existsSync(join(root, "node_modules", ".bun"))) pass("Dependencies installed");
else fail("Dependencies are not installed", "Run: bun install --frozen-lockfile");

// Some older Node versions lack parseEnv, but doctor still needs to report the upgrade advice.
if (nodeMajor >= 22) {
	const { parseEnv } = await import("node:util");
	const devVars = join(root, ".dev.vars");
	const devValues = existsSync(devVars) ? parseEnv(readFileSync(devVars, "utf8")) : {};
	const devValue = (name) => {
		const value = devValues[name];
		return value?.trim() ? value : undefined;
	};
	const hasSecret = Boolean(devValue("BETTER_AUTH_SECRET"));
	if (hasSecret) pass(".dev.vars has BETTER_AUTH_SECRET");
	else if (existsSync(join(web, ".dev.vars"))) {
		fail(
			".dev.vars is still in apps/web; it now lives at the repository root",
			"Run: bun run dev:setup",
		);
	} else fail(".dev.vars is missing or has no BETTER_AUTH_SECRET", "Run: bun run dev:setup");

	const turnstileSite = devValue("TURNSTILE_SITE_KEY");
	const turnstileSecret = devValue("TURNSTILE_SECRET_KEY");
	const passPair =
		turnstileSite === turnstileTestKeys.alwaysPass.siteKey &&
		turnstileSecret === turnstileTestKeys.alwaysPass.secretKey;
	const failureTestKey = [
		turnstileTestKeys.alwaysFail.siteKey,
		turnstileTestKeys.alwaysFail.secretKey,
		turnstileTestKeys.timeoutOrDuplicate.secretKey,
	].some((key) => turnstileSite === key || turnstileSecret === key);
	if (passPair) {
		pass("Turnstile uses Cloudflare's always-pass test pair locally");
	} else if (failureTestKey) {
		warn(
			"Turnstile uses a published failing test key locally",
			"Use the always-pass pair from .dev.vars.example locally; production must use real keys, never test keys.",
		);
	} else if (turnstileSite && turnstileSecret) {
		warn(
			"Turnstile uses real-looking keys in local development",
			"Use Cloudflare's always-pass test pair locally and keep real keys for production; do not turn the check off.",
		);
	} else if (turnstileSite || turnstileSecret) {
		warn(
			"Only one Turnstile key is set",
			"Set the always-pass pair from .dev.vars.example together, or comment both out.",
		);
	} else {
		pass("Turnstile forms are off locally");
	}
}

const d1 = join(web, ".wrangler", "state", "v3", "d1");
const migrated =
	existsSync(d1) &&
	readdirSync(d1, { recursive: true }).some((file) => String(file).endsWith(".sqlite"));
if (migrated) pass("Local D1 database exists");
else fail("Local D1 database has not been created", "Run: bun run dev:setup");

// Gateweave products use the 47xx range locally (site 4700, Track 4710, Agents 4720), away from
// the 3000s and 5173 that most other projects default to.
const PORT = 4710;
// Connect rather than listen: Vite binds "localhost", which can be ::1 only, so a test bind on
// 127.0.0.1 would succeed next to a running server.
const portFree = await new Promise((resolve) => {
	const socket = connect({ port: PORT, host: "localhost", autoSelectFamily: true })
		.once("connect", () => {
			socket.destroy();
			resolve(false);
		})
		.once("error", () => resolve(true));
});
if (portFree) pass(`Port ${PORT} is free for bun run dev`);
else
	warn(
		`Port ${PORT} is in use`,
		`If it is not a Track dev server, run on another port: bun run --cwd apps/web vite dev --port ${PORT + 1}`,
	);

if (failures.length > 0) {
	console.log(`\n${failures.length} problem(s) found.`);
	process.exitCode = 1;
} else {
	console.log("\nAll set. Start the app with: bun run dev");
}
