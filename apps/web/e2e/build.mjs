// Builds the app for the end-to-end tests. It is the normal build, plus TRACK_E2E, which makes
// vite.config.ts turn on what the tests need. One build serves every test server: what differs
// between them is set when they start (e2e/server.mjs). (Run through Node so the variable is set the same way on every platform.)
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const built = spawnSync(
	process.execPath,
	[resolve(root, "node_modules/vite/bin/vite.js"), "build"],
	{
		cwd: root,
		stdio: "inherit",
		env: { ...process.env, TRACK_E2E: "1" },
	},
);
process.exit(built.status ?? 1);
