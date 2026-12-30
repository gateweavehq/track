import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const assets = resolve(import.meta.dirname, "../dist/client/assets");

// Zod was 92 kB of what every page loaded (AGT-391). The browser reads the protocol's plain values
// and its Valibot twins; Zod stays on the server. A browser file that imports a value from a module
// that also builds a Zod schema brings all of Zod back, because the bundler cannot tell that the
// schema calls do nothing, so this looks at what was built rather than at the imports.
it("sends no Zod to the browser", () => {
	const scripts = readdirSync(assets).filter((name) => name.endsWith(".js"));
	expect(scripts.length).toBeGreaterThan(0);
	// Every Zod schema class is made by `$constructor("$ZodType", ...)`, minified or not.
	const withZod = scripts.filter((name) =>
		readFileSync(join(assets, name), "utf8").includes("$ZodType"),
	);
	expect(withZod).toEqual([]);
});
