import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { devSecrets, OPTIONAL_SECRETS } from "./dev-secrets";

// Scalar settings load from .dev.vars. Platform service bindings come from Wrangler.
it("lets local dev load every optional string setting the Worker reads", () => {
	const declared = readFileSync(new URL("../src/server/env.d.ts", import.meta.url), "utf8");
	const optional = [...declared.matchAll(/^\s+([A-Z][A-Z0-9_]+)\?:\s*string;/gm)].map(
		(match) => match[1],
	);
	expect(optional).toContain("TURNSTILE_SECRET_KEY");
	expect(new Set(OPTIONAL_SECRETS)).toEqual(new Set(optional));
});

it("adds only the optional settings that .dev.vars sets", () => {
	expect(
		devSecrets(["BETTER_AUTH_SECRET"], new Set(["TURNSTILE_SITE_KEY", "SOMETHING_ELSE"])),
	).toEqual(["BETTER_AUTH_SECRET", "TURNSTILE_SITE_KEY"]);
});

it("loads the MCP pilot variables without treating its service binding as a secret", () => {
	expect(
		devSecrets(
			["BETTER_AUTH_SECRET"],
			new Set(["MCP_CIMD_CLIENT_IDS", "MCP_CIMD_ADVERTISE", "MCP_CIMD_TRANSPORT"]),
		),
	).toEqual(["BETTER_AUTH_SECRET", "MCP_CIMD_CLIENT_IDS", "MCP_CIMD_ADVERTISE"]);
});
