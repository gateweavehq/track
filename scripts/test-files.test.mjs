import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// A test file renamed out of its runner's pattern stops running without a word. These tests find
// such a file by what it calls, not by its name.
const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const files = execFileSync(
	"git",
	["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
	{
		cwd: fileURLToPath(root),
		encoding: "utf8",
	},
)
	.split("\0")
	.filter((path) => /\.[cm]?[jt]sx?$/.test(path));

/** The files that import `module` and declare a test with it. */
function testsOf(module) {
	const from = new RegExp(`^import [^;]*from "${module}";`, "m");
	return files.filter((path) => {
		const source = read(path);
		return from.test(source) && /^\s*(?:test|it|describe)(?:\.\w+)*\(/m.test(source);
	});
}

const RUNNERS = [
	// The include patterns of apps/web/vitest.config.ts, and Vitest's default in packages/*.
	[
		"Vitest",
		"vitest",
		/^(?:apps\/web\/(?:src|scripts)\/.*\.test\.tsx?|apps\/web\/test\/.*\.test\.ts|packages\/[^/]+\/.*\.test\.tsx?)$/,
	],
	[
		"Playwright",
		String.raw`(?:@playwright/test|\./fixtures(?:\.ts)?)`,
		/^apps\/web\/(?:e2e|perf|smoke)\/.*\.spec\.ts$/,
	],
];

for (const [name, module, pattern] of RUNNERS) {
	test(`${name} finds every file that declares its tests`, () => {
		const found = testsOf(module);
		assert.ok(found.length > 0, `no file declares a ${name} test`);
		assert.deepEqual(
			found.filter((path) => !pattern.test(path)),
			[],
		);
	});
}

test("the test scripts name every node:test file", () => {
	// The root's test script runs scripts/, and apps/web's runs its own scripts/ folder.
	const named = [];
	for (const [manifest, prefix] of [
		["package.json", ""],
		["apps/web/package.json", "apps/web/"],
	]) {
		const { scripts } = JSON.parse(read(manifest));
		for (const word of scripts.test.split(" "))
			if (word.startsWith("scripts/")) named.push(prefix + word);
	}
	assert.deepEqual(named.sort(), testsOf("node:test").sort());
});
