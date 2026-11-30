// Guards deploys against Cloudflare's published Turnstile test keys without printing key values.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const keys = JSON.parse(
	readFileSync(fileURLToPath(new URL("../src/lib/turnstile-test-keys.json", import.meta.url))),
);
const TEST_SITE_KEYS = new Set([
	keys.alwaysPass.siteKey,
	keys.alwaysFail.siteKey,
	keys.interactive.siteKey,
]);
const TEST_SECRET_KEYS = new Set([
	keys.alwaysPass.secretKey,
	keys.alwaysFail.secretKey,
	keys.timeoutOrDuplicate.secretKey,
]);

/** Refuses a published test key visible to the deploy. Existing Worker secrets are write-only. */
export function assertNoConfiguredTestKeys(values) {
	const offenders = Object.entries(values).filter(
		([name, value]) =>
			value &&
			((name.endsWith("SITE_KEY") && TEST_SITE_KEYS.has(value)) ||
				(name.endsWith("SECRET_KEY") && TEST_SECRET_KEYS.has(value))),
	);
	if (offenders.length) {
		throw new Error(
			`Production Turnstile uses a published test key: ${offenders.map(([name]) => name).join(", ")}`,
		);
	}
}
