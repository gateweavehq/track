// Revokes external MCP refresh grants stored without their exact resource. Dry-run by default:
//   node scripts/external-grant-cleanup.mjs --database gateweave-track-staging-eu --env staging
// Add --execute --confirm staging only after the dry run has been reviewed. Never runs anywhere
// unless those flags name it.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const CLEANUP_ENVIRONMENTS = {
	staging: {
		database: "gateweave-track-staging-eu",
		resource: "https://track-staging.gateweave.com/mcp/external",
	},
	cloud: {
		database: "gateweave-track-eu",
		resource: "https://track.gateweave.com/mcp/external",
	},
};

function textOption(values, name) {
	const value = values[name];
	if (typeof value !== "string" || value.length === 0 || value.startsWith("--")) {
		throw new Error(`--${name} needs a value`);
	}
	return value;
}

export function parseCleanupArgs(argv) {
	for (const name of ["database", "env", "resource", "confirm"]) {
		const flag = `--${name}`;
		if (argv.filter((arg) => arg === flag || arg.startsWith(`${flag}=`)).length > 1) {
			throw new Error(`${flag} may only be given once`);
		}
	}
	const { values } = parseArgs({
		args: argv,
		strict: true,
		allowPositionals: false,
		options: {
			database: { type: "string" },
			env: { type: "string" },
			resource: { type: "string" },
			confirm: { type: "string" },
			execute: { type: "boolean", default: false },
		},
	});
	const database = textOption(values, "database");
	const environment = textOption(values, "env");
	const deployment = CLEANUP_ENVIRONMENTS[environment];
	if (!deployment) throw new Error("--env must be staging or cloud");
	if (database !== deployment.database) {
		throw new Error(`--database must be ${deployment.database} for ${environment}`);
	}
	const resource =
		values.resource === undefined ? deployment.resource : textOption(values, "resource");
	if (resource !== deployment.resource) {
		throw new Error(`--resource must be ${deployment.resource} for ${environment}`);
	}
	if (!resource.startsWith("https://") || !resource.endsWith("/mcp/external")) {
		throw new Error("--resource must be an https URL ending in /mcp/external");
	}
	const execute = values.execute === true;
	if (execute && values.confirm !== environment) {
		throw new Error(`--execute needs --confirm ${environment}`);
	}
	return { database, environment, resource, execute };
}

export function jsonStrings(value) {
	let current = value;
	for (let depth = 0; depth < 3; depth++) {
		if (Array.isArray(current)) return current.filter((item) => typeof item === "string" && item);
		if (typeof current !== "string") return [];
		try {
			const parsed = JSON.parse(current);
			if (parsed === current) return current ? [current] : [];
			current = parsed;
		} catch {
			return current ? [current] : [];
		}
	}
	return [];
}

function scopeStrings(value) {
	return jsonStrings(value)
		.flatMap((scope) => scope.split(" "))
		.filter(Boolean);
}

function externalRow(row) {
	return scopeStrings(row.scopes).includes("track:external-read");
}

export function resourcelessExternalRows(rows, externalResource) {
	return rows.filter(
		(row) =>
			externalRow(row) &&
			!(
				jsonStrings(row.resources).length === 1 &&
				jsonStrings(row.resources)[0] === externalResource
			),
	);
}

export function cleanupPlan(rows, externalResource, execute = false) {
	const stale = resourcelessExternalRows(rows, externalResource);
	return {
		execute,
		count: stale.length,
		kept: rows.filter(externalRow).length - stale.length,
		ids: stale.map((row) => row.id),
		statements: execute ? revokeStatements(stale) : [],
	};
}

function sqlString(value) {
	return `'${String(value).replaceAll("'", "''")}'`;
}

export function revokeStatements(rows) {
	return rows.flatMap((row) => {
		const id = sqlString(row.id);
		return [
			`DELETE FROM oauth_access_token WHERE refresh_id = ${id};`,
			`DELETE FROM oauth_refresh_token WHERE id = ${id};`,
		];
	});
}

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const requireFromWeb = createRequire(new URL("../apps/web/package.json", import.meta.url));
const wranglerEntry = join(
	dirname(requireFromWeb.resolve("wrangler/package.json")),
	"bin",
	"wrangler.js",
);

export { repoRoot };

export function wrangler(args, spawn = spawnSync) {
	const result = spawn(process.execPath, [wranglerEntry, ...args], {
		encoding: "utf8",
		cwd: repoRoot,
	});
	if (result.status !== 0) {
		throw new Error(result.stderr || result.stdout || result.error?.message || "wrangler failed");
	}
	return result.stdout;
}

function readRows(options) {
	const out = wrangler([
		"d1",
		"execute",
		options.database,
		"--remote",
		"--yes",
		"--json",
		"--env",
		options.environment,
		"--command",
		"SELECT id, scopes, resources FROM oauth_refresh_token",
	]);
	return JSON.parse(out).flatMap((part) => part.results ?? []);
}

function writeStatement(statement, options) {
	wrangler([
		"d1",
		"execute",
		options.database,
		"--remote",
		"--yes",
		"--env",
		options.environment,
		"--command",
		statement,
	]);
}

export async function main(
	argv = process.argv.slice(2),
	io = { readRows, writeStatement, log: console.log },
) {
	const options = parseCleanupArgs(argv);
	const rows = await io.readRows(options);
	const plan = cleanupPlan(rows, options.resource, options.execute);
	io.log(
		`${options.execute ? "revoking" : "dry run: would revoke"} ${plan.count} resource-less external grant(s); keeping ${plan.kept} external grant(s) with the exact resource`,
	);
	if (plan.ids.length > 0) io.log(`grant ids: ${plan.ids.join(", ")}`);
	for (const statement of plan.statements) {
		await io.writeStatement(statement, options);
	}
	return plan;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/"))) {
	await main();
}
