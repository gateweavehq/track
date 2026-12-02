// Revokes external MCP refresh grants stored without their exact resource. Dry-run by default:
//   node scripts/external-grant-cleanup.mjs --database DB --resource https://track.example.com/mcp/external
// Add --execute only after the dry run has been reviewed. Never runs anywhere unless those flags name it.
import { spawnSync } from "node:child_process";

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

export function resourcelessExternalRows(rows, externalResource) {
	return rows.filter(
		(row) =>
			scopeStrings(row.scopes).includes("track:external-read") &&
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

function wrangler(args) {
	const result = spawnSync("pnpm", ["wrangler", ...args], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(result.stderr || result.stdout);
	return result.stdout;
}

async function main() {
	const args = process.argv.slice(2);
	const value = (name) => args[args.indexOf(name) + 1];
	const database = value("--database");
	const resource = value("--resource");
	const environment = value("--env");
	const execute = args.includes("--execute");
	if (!database || !resource)
		throw new Error("Usage: --database <d1> --resource <external-url> [--env <name>] [--execute]");
	const envArgs = environment ? ["--env", environment] : [];
	const out = wrangler([
		"d1",
		"execute",
		database,
		"--remote",
		"--yes",
		"--json",
		...envArgs,
		"--command",
		"SELECT id, scopes, resources FROM oauth_refresh_token",
	]);
	const parsed = JSON.parse(out);
	const rows = parsed.flatMap((part) => part.results ?? []);
	const plan = cleanupPlan(rows, resource, execute);
	console.log(
		`${execute ? "revoking" : "dry run: would revoke"} ${plan.count} resource-less external grant(s)`,
	);
	if (plan.ids.length > 0) console.log(`grant ids: ${plan.ids.join(", ")}`);
	for (const statement of plan.statements) {
		wrangler(["d1", "execute", database, "--remote", "--yes", ...envArgs, "--command", statement]);
	}
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/"))) {
	await main();
}
