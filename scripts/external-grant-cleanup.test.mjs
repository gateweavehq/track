import assert from "node:assert/strict";
import { test } from "node:test";
import {
	CLEANUP_ENVIRONMENTS,
	cleanupPlan,
	jsonStrings,
	main,
	parseCleanupArgs,
	repoRoot,
	resourcelessExternalRows,
	revokeStatements,
	wrangler,
} from "./external-grant-cleanup.mjs";

const staging = CLEANUP_ENVIRONMENTS.staging;
const dryRunArgs = ["--database", staging.database, "--env", "staging"];
const externalRows = [
	{
		id: "good",
		scopes: JSON.stringify(["track:external-read"]),
		resources: JSON.stringify([staging.resource]),
	},
	{ id: "missing", scopes: JSON.stringify(["track:external-read"]), resources: null },
];

test("external grant cleanup finds only external rows without the exact resource", () => {
	const rows = [
		...externalRows,
		{ id: "operator", scopes: JSON.stringify(["track"]), resources: null },
		{
			id: "wrong",
			scopes: JSON.stringify(JSON.stringify(["track:external-read"])),
			resources: JSON.stringify(["https://track.test/mcp"]),
		},
		{ id: "plain", scopes: "openid track:external-read", resources: null },
	];
	assert.deepEqual(
		resourcelessExternalRows(rows, staging.resource).map((row) => row.id),
		["missing", "wrong", "plain"],
	);
});

test("external grant cleanup revoke statements are idempotent and delete dependent tokens first", () => {
	assert.deepEqual(revokeStatements([{ id: "r1" }]), [
		"DELETE FROM oauth_access_token WHERE refresh_id = 'r1';",
		"DELETE FROM oauth_refresh_token WHERE id = 'r1';",
	]);
	assert.deepEqual(jsonStrings('"openid track"'), ["openid track"]);
});

test("external grant cleanup parses strict deployment arguments", () => {
	assert.deepEqual(parseCleanupArgs(dryRunArgs), {
		database: staging.database,
		environment: "staging",
		resource: staging.resource,
		execute: false,
	});
	assert.throws(() => parseCleanupArgs([]), /--database/);
	assert.throws(() => parseCleanupArgs(["--database", staging.database]), /--env/);
	assert.throws(
		() => parseCleanupArgs(["--database", staging.database, "--env"]),
		/needs a value|argument missing/,
	);
	assert.throws(
		() => parseCleanupArgs(["--database", staging.database, "--env", "--execute"]),
		/ambiguous|argument missing/,
	);
	assert.throws(
		() => parseCleanupArgs(["--database", staging.database, "--env", "production"]),
		/--env must be staging or cloud/,
	);
	assert.throws(
		() => parseCleanupArgs(["--database", "gateweave-track-eu", "--env", "staging"]),
		/--database must be/,
	);
	assert.throws(
		() => parseCleanupArgs([...dryRunArgs, "--env", "cloud"]),
		/--env may only be given once/,
	);
});

test("external grant cleanup refuses a resource different from the deployment", () => {
	assert.throws(
		() => parseCleanupArgs([...dryRunArgs, "--resource", "https://track.example.com/mcp/external"]),
		/--resource must be/,
	);
	assert.throws(
		() =>
			parseCleanupArgs([
				...dryRunArgs,
				"--resource",
				"http://track-staging.gateweave.com/mcp/external",
			]),
		/--resource must be/,
	);
});

test("external grant cleanup dry run is the default and writes nothing", async () => {
	const writes = [];
	const logs = [];
	const plan = await main(dryRunArgs, {
		readRows: (options) => {
			assert.equal(options.resource, staging.resource);
			return externalRows;
		},
		writeStatement: (statement) => writes.push(statement),
		log: (line) => logs.push(line),
	});
	assert.equal(plan.execute, false);
	assert.deepEqual(plan.statements, []);
	assert.equal(plan.count, 1);
	assert.equal(plan.kept, 1);
	assert.deepEqual(writes, []);
	assert.match(logs[0], /dry run: would revoke 1/);
	assert.match(logs[0], /keeping 1/);
});

test("external grant cleanup requires the matching confirmation before executing", async () => {
	assert.throws(
		() => parseCleanupArgs([...dryRunArgs, "--execute"]),
		/--execute needs --confirm staging/,
	);
	assert.throws(
		() => parseCleanupArgs([...dryRunArgs, "--execute", "--confirm", "cloud"]),
		/--execute needs --confirm staging/,
	);
	const writes = [];
	const plan = await main([...dryRunArgs, "--execute", "--confirm", "staging"], {
		readRows: () => externalRows,
		writeStatement: (statement) => writes.push(statement),
		log: () => {},
	});
	assert.equal(plan.execute, true);
	assert.equal(writes.length, 2);
});

test("external grant cleanup starts wrangler shell-free from the repo root", () => {
	let call;
	wrangler(["d1", "execute"], (executable, args, options) => {
		call = { executable, args, options };
		return { status: 0, stdout: "[]" };
	});
	assert.equal(call.executable, process.execPath);
	assert.match(call.args[0], /wrangler.*bin.*wrangler\.js$/);
	assert.deepEqual(call.args.slice(1), ["d1", "execute"]);
	assert.equal(call.options.shell, undefined);
	assert.equal(call.options.cwd, repoRoot);
	assert.equal(call.options.encoding, "utf8");
});

test("external grant cleanup reports a spawn failure with a non-empty message", () => {
	assert.throws(
		() => wrangler([], () => ({ status: null, error: new Error("spawn unavailable") })),
		/spawn unavailable/,
	);
	assert.throws(() => wrangler([], () => ({ status: 1 })), /wrangler failed/);
});

test("external grant cleanup dry-run plan has no statements", () => {
	assert.deepEqual(cleanupPlan(externalRows, staging.resource), {
		execute: false,
		count: 1,
		kept: 1,
		ids: ["missing"],
		statements: [],
	});
	assert.equal(cleanupPlan(externalRows, staging.resource, true).statements.length, 2);
});
