import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [cloudflareTest({ wrangler: { configPath: "./test/wrangler.jsonc" } })],
	// Integration tests read the app's pure portable-file code in this Worker isolate.
	resolve: {
		alias: {
			"#": fileURLToPath(new URL("../../apps/web/src", import.meta.url)).replaceAll("\\", "/"),
		},
	},
});
