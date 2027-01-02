import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bunTestFiles, WORKERS_ONLY } from "./bun-test.mjs";

// A test file renamed out of its runner's pattern stops running without a word. These tests find
// such a file by what it calls, not by its name.
const root = new URL("../", import.meta.url);
// A byte order mark before the first import would hide the file from `testsOf`.
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/^\uFEFF/, "");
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
		// The root names them in test:scripts so the Windows job can run them alone.
		const command = scripts["test:scripts"] ?? scripts.test;
		for (const word of command.split(" "))
			if (word.startsWith("scripts/")) named.push(prefix + word);
	}
	assert.deepEqual(named.sort(), testsOf("node:test").sort());
});

test("every Vitest file runs under bun test too or needs the Workers runtime, never neither", () => {
	// AGT-391: during the trial a file outside both lists would silently drop out of the Bun run, and
	// after it, out of every run.
	const underBun = bunTestFiles().flatMap((group) => group.files);
	const vitest = testsOf("vitest");
	assert.deepEqual(
		vitest.filter((path) => !underBun.includes(path) && !WORKERS_ONLY.test(path)),
		[],
	);
	assert.deepEqual(
		underBun.filter((path) => WORKERS_ONLY.test(path) || !vitest.includes(path)),
		[],
	);
	assert.ok(underBun.length > 100, `only ${underBun.length} files run under bun test`);
});
