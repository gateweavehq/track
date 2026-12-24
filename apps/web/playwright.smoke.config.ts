import { defineConfig, devices } from "@playwright/test";

// Smoke tests: `TRACK_SMOKE_URL=https://track.example.com bun run test:smoke`. They check a live
// deployment from outside, right after it is deployed, as a visitor's browser would. Unlike the
// e2e and perf suites, they start no server and build nothing. Gateweave Cloud's deploys run them
// on staging, production and the demo (.github/workflows/deploy.yml).
const url = process.env.TRACK_SMOKE_URL;
if (!url)
	throw new Error(
		"Set TRACK_SMOKE_URL to the deployment to check, such as https://track.example.com",
	);

export default defineConfig({
	testDir: "smoke",
	timeout: 90_000,
	expect: { timeout: 20_000 },
	fullyParallel: false,
	workers: 1,
	forbidOnly: Boolean(process.env.CI),
	// A live deployment is reached over the internet, and a deploy takes a few seconds to reach
	// every location. A second try tells a blip from a broken release.
	retries: 1,
	reporter: "list",
	outputDir: "test-results-smoke",
	use: {
		baseURL: new URL(url).origin,
		trace: "retain-on-failure",
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
