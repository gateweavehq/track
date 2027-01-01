#!/usr/bin/env node
// The trial of `bun test` (AGT-391): the tests that need no Workers runtime run under Bun as well as
// under Vitest, for a week, and then only under Bun. Bun reads no vitest.config.ts and would also take
// the node:test files under scripts/, so this script is the one place that says which files it runs.
// `--reverse` runs each group in the opposite order: all files share one process under Bun, so a
// `vi.mock` that leaks into another file shows as a failure in one of the two orders.
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

// Each group runs from its own folder, so that its tsconfig.json resolves its paths.
export const GROUPS = [
	{ cwd: "packages/protocol", pattern: /^packages\/protocol\/.*\.test\.tsx?$/ },
	// The `unit` project of apps/web/vitest.config.ts. Its `worker` project (test/) needs workerd.
	{ cwd: "apps/web", pattern: /^apps\/web\/(?:src\/.*\.test\.tsx?|scripts\/.*\.test\.ts)$/ },
];

// Vitest only: these run in workerd or start it (@cloudflare/vitest-plugin, a global setup).
export const WORKERS_ONLY =
	/^(?:packages\/sync-server\/|packages\/sync-client\/|apps\/web\/test\/)/;

/** Lets a closed dialog hand the focus back before the page is gone. */
const LATE = fileURLToPath(new URL("./bun-late.ts", import.meta.url));

/** The files of each group, sorted, from what git tracks or would track. */
export function bunTestFiles(cwd = root) {
	const files = execFileSync(
		"git",
		["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
		{
			cwd,
			encoding: "utf8",
		},
	)
		.split("\0")
		.sort();
	return GROUPS.map((group) => ({
		...group,
		files: files.filter((path) => group.pattern.test(path)),
	}));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const reverse = process.argv.includes("--reverse");
	let failed = false;
	for (const { cwd, files } of bunTestFiles()) {
		const own = files.map((path) => `./${path.slice(cwd.length + 1)}`);
		if (reverse) own.reverse();
		console.log(`bun test: ${own.length} files in ${cwd}${reverse ? ", in reverse order" : ""}`);
		const run = spawnSync("bun", ["test", "--preload", LATE, ...own], {
			cwd: `${root}${cwd}`,
			stdio: "inherit",
		});
		if (run.status !== 0) failed = true;
	}
	process.exit(failed ? 1 : 0);
}
