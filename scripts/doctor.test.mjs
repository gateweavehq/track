import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";

const repository = join(import.meta.dirname, "..");

function runDoctor(contents, oldPath = false) {
	const temp = realpathSync(tmpdir());
	const root = realpathSync(mkdtempSync(join(temp, "track-doctor-")));
	assert.equal(dirname(root), temp);
	try {
		const bin = join(root, "bin");
		mkdirSync(bin);
		mkdirSync(join(root, "scripts"));
		mkdirSync(join(root, "apps/web/src/lib"), { recursive: true });
		mkdirSync(join(root, "apps/web/.wrangler/state/v3/d1"), { recursive: true });
		mkdirSync(join(root, "node_modules/.pnpm"), { recursive: true });
		for (const file of [
			"scripts/doctor.mjs",
			"apps/web/src/lib/turnstile-test-keys.json",
			".node-version",
		]) {
			copyFileSync(join(repository, file), join(root, file));
		}
		// The diagnostic tests do not depend on the machine's package-manager installation.
		writeFileSync(join(root, "package.json"), JSON.stringify({ packageManager: "pnpm@0.0.0" }));
		writeFileSync(join(bin, "pnpm"), "#!/bin/sh\necho 0.0.0\n", { mode: 0o755 });
		writeFileSync(join(bin, "pnpm.cmd"), "@echo off\r\necho 0.0.0\r\n");
		const env = { ...process.env };
		const path = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
		env[path] = `${bin}${delimiter}${env[path] ?? ""}`;
		writeFileSync(join(root, "apps/web/.wrangler/state/v3/d1/test.sqlite"), "");
		if (contents !== null) {
			writeFileSync(join(root, oldPath ? "apps/web/.dev.vars" : ".dev.vars"), contents);
		}
		const result = spawnSync(process.execPath, [join(root, "scripts/doctor.mjs")], {
			cwd: root,
			encoding: "utf8",
			env,
		});
		assert.equal(result.error, undefined);
		return { status: result.status, output: result.stdout + result.stderr };
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

test("doctor recognizes exported, quoted, and commented local settings", () => {
	const secret = "fake auth secret with spaces";
	const site = "fake-site-key";
	const turnstileSecret = "fake-turnstile-secret";
	const result = runDoctor(
		`# local fixture\n  export BETTER_AUTH_SECRET = "${secret}" # comment\n` +
			` TURNSTILE_SITE_KEY = '${site}' # comment\n\texport TURNSTILE_SECRET_KEY = "${turnstileSecret}"\n`,
	);
	assert.equal(result.status, 0, result.output);
	assert.match(result.output, /ok {4}\.dev\.vars has BETTER_AUTH_SECRET/);
	assert.match(result.output, /warn {2}Turnstile uses real-looking keys in local development/);
	for (const value of [secret, site, turnstileSecret]) {
		assert.doesNotMatch(result.output, new RegExp(value));
	}
});

test("doctor treats empty and missing secrets as unset", () => {
	for (const contents of ['BETTER_AUTH_SECRET = "  "\n', "# no secret\n", null]) {
		const result = runDoctor(contents);
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /FAIL {2}\.dev\.vars is missing or has no BETTER_AUTH_SECRET/);
		assert.match(result.output, /ok {4}Turnstile forms are off locally/);
	}
});

test("doctor reports a lone Turnstile key and the old path", () => {
	const lone = runDoctor('export BETTER_AUTH_SECRET="fake"\nTURNSTILE_SITE_KEY="fake-site"\n');
	assert.equal(lone.status, 0, lone.output);
	assert.match(lone.output, /warn {2}Only one Turnstile key is set/);

	const old = runDoctor("BETTER_AUTH_SECRET=fake\n", true);
	assert.equal(old.status, 1, old.output);
	assert.match(old.output, /FAIL {2}\.dev\.vars is still in apps\/web/);
});
