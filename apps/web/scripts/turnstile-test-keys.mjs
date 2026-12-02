// Guards deploys against Cloudflare's published Turnstile test keys without printing key values.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const keys = JSON.parse(
	readFileSync(fileURLToPath(new URL("../src/lib/turnstile-test-keys.json", import.meta.url))),
);
const TEST_KEYS = new Set(
	Object.values(keys).flatMap(({ siteKey, secretKey }) => [siteKey, secretKey]),
);

/** Refuses a published test key visible to the deploy. Existing Worker secrets are write-only. */
export function assertNoConfiguredTestKeys(values) {
	// Only an explicitly local or staging deployment may ship a test key; an unset or unknown
	// mode is production here, as it is in the Worker's runtime check.
	if (values.GATEWEAVE_ENVIRONMENT === "staging" || values.GATEWEAVE_ENVIRONMENT === "local")
		return;
	const offenders = Object.entries(values).filter(
		([name, value]) =>
			value && (name.endsWith("SITE_KEY") || name.endsWith("SECRET_KEY")) && TEST_KEYS.has(value),
	);
	if (offenders.length) {
		throw new Error(
			`Production Turnstile uses a published test key: ${offenders.map(([name]) => name).join(", ")}`,
		);
	}
}
