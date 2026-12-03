import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";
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

it("keeps the self-hosted settings table and example aligned with the declared names", () => {
	const root = new URL("../../../", import.meta.url);
	const declared = readFileSync(new URL("../src/server/env.d.ts", import.meta.url), "utf8");
	const config = unstable_readConfig(
		{ config: fileURLToPath(new URL("wrangler.jsonc", root)) },
		{ hideWarnings: true },
	);
	const names = new Set([
		...Array.from(declared.matchAll(/^\s+([A-Z][A-Z0-9_]+)\??:\s*\S[^;]*;/gm), (match) => match[1]),
		...(config.secrets?.required ?? []),
	]);
	// The private metadata transport is an optional Worker service binding.
	expect(names.delete("MCP_CIMD_TRANSPORT")).toBe(true);
	expect(names.delete("GROWTH_FLOWS_REVIEW")).toBe(true);

	const example = readFileSync(new URL(".dev.vars.example", root), "utf8");
	const guide = readFileSync(new URL("docs/self-hosting.md", root), "utf8");
	const settings = guide.split(/^## Settings\s*$/m)[1]?.split(/^#{2,3} /m, 1)[0];
	const table = settings?.match(/^\|\s*Name\s*\|[^\r\n]*\r?\n(?:^\|[^\r\n]*(?:\r?\n|$))+/m)?.[0];
	expect(table, "Self-hosting settings table").toBeDefined();
	const exampleNames = new Set(
		Array.from(example.matchAll(/^\s*(?:#\s*)?([A-Z][A-Z0-9_]+)\s*=/gm), (match) => match[1]),
	);
	const documentedNames = new Set(
		Array.from((table ?? "").matchAll(/^\|\s*`([A-Z][A-Z0-9_]+)`\s*\|/gm), (match) => match[1]),
	);
	expect.soft(exampleNames, ".dev.vars.example").toEqual(names);
	expect(documentedNames, "Self-hosting settings table").toEqual(names);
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
