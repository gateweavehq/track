import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const DAY = 24 * 60 * 60 * 1000;
const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

/** The packages of bun.lock, read with Bun's own parser since the file is JSON with commas. */
async function lockedPackages() {
	const { stdout } = await exec(
		"bun",
		[
			"-e",
			"console.log(JSON.stringify(Bun.JSONC.parse(await Bun.file(process.argv[1]).text()).packages))",
			fileURLToPath(new URL("../bun.lock", import.meta.url)),
		],
		{ windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
	);
	return JSON.parse(stdout);
}

test("the lock keeps Linux binary filters and install-script metadata", async () => {
	// An older updater can keep the lock's format number and still drop these fields.
	const packages = await lockedPackages();
	let pairs = 0;
	for (const [name, entry] of Object.entries(packages)) {
		if (!name.includes("-linux") || !name.includes("musl")) continue;
		const base = name.replace("-linuxmusl-", "-linux-").replace(/-musl$/, "");
		const other = packages[base] ? base : `${base}-gnu`;
		// Some architectures ship a single Linux binary.
		if (other === name || !packages[other]) continue;
		assert.equal(entry[2].libc, "musl", name);
		assert.equal(packages[other][2].libc, "glibc", other);
		pairs += 1;
	}
	assert.ok(pairs > 0, "bun.lock must hold pairs of Linux binaries");
	const withScripts = Object.values(packages)
		.filter((entry) => entry[2]?.hasInstallScript)
		.map((entry) => entry[0].slice(0, entry[0].lastIndexOf("@")));
	assert.deepEqual([...new Set(withScripts)].sort(), ["esbuild", "fsevents", "workerd"]);
});

/** An empty project with this repository's install settings. */
async function fixture() {
	const directory = await mkdtemp(join(tmpdir(), "track-install-"));
	await copyFile(new URL("../bunfig.toml", import.meta.url), join(directory, "bunfig.toml"));
	return directory;
}

function install(cwd, registry, args = []) {
	return exec("bun", ["install", "--no-cache", "--registry", registry, ...args], {
		cwd,
		timeout: 30_000,
		windowsHide: true,
		env: { ...process.env, BUN_INSTALL_CACHE_DIR: join(cwd, "cache") },
	});
}

/** A loopback registry that serves `name` with the given versions and their ages in days. */
async function registryWith(name, ages) {
	const server = createServer((request, response) => {
		if (request.url !== `/${name.replaceAll("/", "%2f")}` && request.url !== `/${name}`)
			return response.writeHead(404).end();
		const versions = {};
		const time = {};
		for (const [version, days] of Object.entries(ages)) {
			const tarball = `${url}/${name}-${version}.tgz`;
			versions[version] = { name, version, dist: { tarball } };
			time[version] = new Date(Date.now() - days * DAY).toISOString();
		}
		const latest = Object.keys(ages).at(-1);
		response.writeHead(200, { "content-type": "application/json" });
		response.end(JSON.stringify({ name, versions, time, "dist-tags": { latest } }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const url = `http://127.0.0.1:${server.address().port}`;
	return { url, close: () => server.close() };
}

/** Resolves `name@version` from `registry` with this repository's bunfig.toml. */
async function resolve(registry, name, version) {
	const directory = await fixture();
	try {
		await writeFile(
			join(directory, "package.json"),
			JSON.stringify({ name: "fixture", dependencies: { [name]: version } }),
		);
		await install(directory, registry, ["--lockfile-only", "--ignore-scripts"]);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

const refusedForAge = (error) => error.stderr.includes("minimum-release-age: 1209600");

test("a new version is refused until it is 14 days old", async () => {
	const name = "track-age-fixture";
	const registry = await registryWith(name, { "1.0.0": 15, "1.0.1": 13 });
	try {
		await resolve(registry.url, name, "1.0.0");
		await assert.rejects(resolve(registry.url, name, "1.0.1"), refusedForAge);
	} finally {
		registry.close();
	}
});

/** The exact names bunfig.toml exempts from the 14 days. */
async function exempted() {
	const config = await readFile(new URL("../bunfig.toml", import.meta.url), "utf8");
	const list = config.match(/^minimumReleaseAgeExcludes = \[([^\]]*)\]/m);
	assert.ok(list, "bunfig.toml must list the trusted toolchain in minimumReleaseAgeExcludes");
	return [...list[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

test("the trusted toolchain is named package by package, platform binaries included", async () => {
	// Bun matches these names exactly: a pattern such as "@vitest/*" exempts nothing. A tool whose
	// own platform binary or lockstep package is not exempt cannot take its new release either.
	const names = await exempted();
	assert.ok(names.includes("wrangler") && names.includes("typescript"), "toolchain missing");
	assert.deepEqual(
		names.filter((name) => /[*?[\]{}!]/.test(name)),
		[],
	);
	const family = /^(?:@typescript\/typescript-|@cloudflare\/workerd-|@vitest\/)/;
	const locked = Object.values(await lockedPackages()).map((entry) =>
		entry[0].slice(0, entry[0].lastIndexOf("@")),
	);
	assert.deepEqual(
		[...new Set(locked.filter((name) => family.test(name) && !names.includes(name)))],
		[],
	);
});

test("a trusted toolchain package may resolve before it is 14 days old", async () => {
	// Served by the loopback registry under the toolchain's name, so nothing leaves this machine.
	const registry = await registryWith("wrangler", { "1.0.0": 2 });
	try {
		await resolve(registry.url, "wrangler", "1.0.0");
	} finally {
		registry.close();
	}
});

test("only esbuild and workerd run their install scripts", async () => {
	const { trustedDependencies } = manifest;
	assert.deepEqual(trustedDependencies, ["esbuild", "workerd"]);
	const directory = await fixture();
	try {
		// Local stand-ins. Without a list of our own, Bun would trust sharp by default.
		const dependencies = {};
		for (const name of ["esbuild", "workerd", "sharp"]) {
			const folder = join(directory, "fixtures", name);
			await mkdir(folder, { recursive: true });
			await writeFile(
				join(folder, "package.json"),
				JSON.stringify({ name, version: "0.0.0", scripts: { postinstall: "node marker.cjs" } }),
			);
			await writeFile(
				join(folder, "marker.cjs"),
				"require('node:fs').writeFileSync('executed', 'yes')",
			);
			dependencies[name] = `file:./fixtures/${name}`;
		}
		await writeFile(
			join(directory, "package.json"),
			JSON.stringify({ name: "fixture", dependencies, trustedDependencies }),
		);
		await install(directory, "http://127.0.0.1:1");
		const installed = (name, file) => readFile(join(directory, "node_modules", name, file), "utf8");
		for (const name of trustedDependencies) assert.equal(await installed(name, "executed"), "yes");
		await installed("sharp", "package.json");
		await assert.rejects(installed("sharp", "executed"), { code: "ENOENT" });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
