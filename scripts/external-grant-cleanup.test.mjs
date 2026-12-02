import assert from "node:assert/strict";
import { test } from "node:test";
import {
	cleanupPlan,
	jsonStrings,
	resourcelessExternalRows,
	revokeStatements,
} from "./external-grant-cleanup.mjs";

test("external grant cleanup finds only external rows without the exact resource", () => {
	const rows = [
		{
			id: "good",
			scopes: JSON.stringify(["track:external-read"]),
			resources: JSON.stringify(["https://track.test/mcp/external"]),
		},
		{ id: "missing", scopes: JSON.stringify(["track:external-read"]), resources: null },
		{ id: "operator", scopes: JSON.stringify(["track"]), resources: null },
		{
			id: "wrong",
			scopes: JSON.stringify(JSON.stringify(["track:external-read"])),
			resources: JSON.stringify(["https://track.test/mcp"]),
		},
		{ id: "plain", scopes: "openid track:external-read", resources: null },
	];
	assert.deepEqual(
		resourcelessExternalRows(rows, "https://track.test/mcp/external").map((row) => row.id),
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

test("external grant cleanup dry run reports rows without writing statements", () => {
	const rows = [{ id: "r1", scopes: ["track:external-read"], resources: null }];
	assert.deepEqual(cleanupPlan(rows, "https://track.test/mcp/external"), {
		execute: false,
		count: 1,
		ids: ["r1"],
		statements: [],
	});
	assert.equal(cleanupPlan(rows, "https://track.test/mcp/external", true).statements.length, 2);
});
