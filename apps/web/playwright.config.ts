import { defineConfig, devices } from "@playwright/test";
import { READY } from "./e2e/own-servers.ts";
import { PORT, WORKERS } from "./e2e/servers.ts";

export default defineConfig({
	testDir: "e2e",
	timeout: 60_000,
	expect: { timeout: 10_000 },
	// A worker has a server of its own, and its tests share that but never data: every test signs up
	// its own user and workspace.
	fullyParallel: true,
	forbidOnly: Boolean(process.env.CI),
	retries: 0,
	// As many as the machine has room for (e2e/servers.ts).
	workers: WORKERS,
	reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
	use: {
		baseURL: `http://localhost:${PORT}`,
		trace: "retain-on-failure",
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
	// The tests run against the production build, since the service worker that lets Track start
	// offline exists only there. One command starts every worker's server, all at the same time.
	webServer: {
		command: "node e2e/server.mjs",
		wait: { stdout: READY },
		timeout: 120_000,
		stdout: "pipe",
		stderr: "pipe",
	},
});
