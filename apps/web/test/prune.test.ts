import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";
import { startTrack } from "./track-worker";

const origin = "https://track.test";
const HOUR = 3_600_000;

let track: Awaited<ReturnType<typeof startTrack>>;

beforeAll(async () => {
	track = await startTrack(origin);
	const now = Date.now();
	await track.db.batch([
		track.db
			.prepare(
				"INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('someone', 'Someone', 'someone@example.com', 1, ?1, ?1)",
			)
			.bind(now),
		track.db.prepare(
			"INSERT INTO organization (id, name, slug, created_at) VALUES ('prunable', 'Prunable', 'prunable', 0)",
		),
		track.db
			.prepare(
				"INSERT INTO oauth_client (id, client_id, redirect_uris, created_at, updated_at) VALUES ('an-app', 'an-app', '[]', ?1, ?1)",
			)
			.bind(now),
	]);
});

afterAll(async () => {
	await track?.dispose();
});

async function has(table: string, rowId: string) {
	const row = await track.db.prepare(`SELECT id FROM ${table} WHERE id = ?`).bind(rowId).first();
	return row !== null;
}

describe("the daily cron", () => {
	const past = () => Date.now() - HOUR;
	const future = () => Date.now() + HOUR;

	it("deletes sessions past their time, with the address and browser they hold", async () => {
		const add = (rowId: string, expiresAt: number) =>
			track.db
				.prepare(
					"INSERT INTO session (id, user_id, token, ip_address, user_agent, expires_at, created_at, updated_at) VALUES (?1, 'someone', ?1, '203.0.113.9', 'A browser', ?2, ?2, ?2)",
				)
				.bind(rowId, expiresAt);
		await track.db.batch([add("old-session", past()), add("live-session", future())]);
		await track.runScheduled();
		expect(await has("session", "old-session")).toBe(false);
		expect(await has("session", "live-session")).toBe(true);
	});

	it("deletes verifications past their time", async () => {
		const add = (rowId: string, expiresAt: number) =>
			track.db
				.prepare(
					"INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES (?1, ?1, 'a code', ?2, ?2, ?2)",
				)
				.bind(rowId, expiresAt);
		await track.db.batch([add("old-verification", past()), add("live-verification", future())]);
		await track.runScheduled();
		expect(await has("verification", "old-verification")).toBe(false);
		expect(await has("verification", "live-verification")).toBe(true);
	});

	it("deletes invitations past their time, and the addresses they hold", async () => {
		const add = (rowId: string, expiresAt: number) =>
			track.db
				.prepare(
					"INSERT INTO invitation (id, organization_id, email, status, expires_at, inviter_id) VALUES (?1, 'prunable', ?1 || '@example.com', 'pending', ?2, 'someone')",
				)
				.bind(rowId, expiresAt);
		await track.db.batch([add("old-invitation", past()), add("live-invitation", future())]);
		await track.runScheduled();
		expect(await has("invitation", "old-invitation")).toBe(false);
		expect(await has("invitation", "live-invitation")).toBe(true);
	});

	it("deletes tokens past their time, and an access token goes with its refresh token", async () => {
		const addRefresh = (rowId: string, expiresAt: number) =>
			track.db
				.prepare(
					"INSERT INTO oauth_refresh_token (id, token, client_id, user_id, scopes, expires_at, created_at) VALUES (?1, ?1, 'an-app', 'someone', '[]', ?2, ?2)",
				)
				.bind(rowId, expiresAt);
		const addAccess = (rowId: string, expiresAt: number, refreshId: string | null) =>
			track.db
				.prepare(
					"INSERT INTO oauth_access_token (id, token, client_id, user_id, scopes, refresh_id, expires_at, created_at) VALUES (?1, ?1, 'an-app', 'someone', '[]', ?3, ?2, ?2)",
				)
				.bind(rowId, expiresAt, refreshId);
		await track.db.batch([
			addRefresh("old-refresh", past()),
			addRefresh("live-refresh", future()),
			addAccess("old-access", past(), "live-refresh"),
			addAccess("live-access", future(), "live-refresh"),
			addAccess("orphaned-access", future(), "old-refresh"),
		]);
		await track.runScheduled();
		expect(await has("oauth_refresh_token", "old-refresh")).toBe(false);
		expect(await has("oauth_refresh_token", "live-refresh")).toBe(true);
		expect(await has("oauth_access_token", "old-access")).toBe(false);
		expect(await has("oauth_access_token", "orphaned-access")).toBe(false);
		expect(await has("oauth_access_token", "live-access")).toBe(true);
	});

	it("deletes client assertions past their time", async () => {
		const add = (rowId: string, expiresAt: number) =>
			track.db
				.prepare("INSERT INTO oauth_client_assertion (id, expires_at) VALUES (?1, ?2)")
				.bind(rowId, expiresAt);
		await track.db.batch([add("old-assertion", past()), add("live-assertion", future())]);
		await track.runScheduled();
		expect(await has("oauth_client_assertion", "old-assertion")).toBe(false);
		expect(await has("oauth_client_assertion", "live-assertion")).toBe(true);
	});

	it("deletes external MCP audit rows after thirty days", async () => {
		const insert = (rowId: string, createdAt: number) =>
			track.db
				.prepare(
					"INSERT INTO external_mcp_audit (id, user_id, client_id, consent_id, workspace_slug, tool, input_hash, outcome, created_at, finished_at) VALUES (?1, 'someone', 'an-app', 'a-consent', 'prunable', 'search_issues', ?1, 'success', ?2, ?2)",
				)
				.bind(rowId, createdAt);
		const now = Date.now();
		await track.db.batch([
			insert("old-external-audit", now - 31 * 24 * HOUR),
			insert("live-external-audit", now - 29 * 24 * HOUR),
		]);
		await track.runScheduled();
		expect(await has("external_mcp_audit", "old-external-audit")).toBe(false);
		expect(await has("external_mcp_audit", "live-external-audit")).toBe(true);
	});

	it("closes external MCP audit rows stuck in started, and leaves fresh ones running", async () => {
		const insert = (rowId: string, outcome: string, createdAt: number) =>
			track.db
				.prepare(
					"INSERT INTO external_mcp_audit (id, user_id, client_id, consent_id, workspace_slug, tool, input_hash, outcome, created_at, finished_at) VALUES (?1, 'someone', 'an-app', 'a-consent', 'prunable', 'search_issues', ?1, ?3, ?2, NULL)",
				)
				.bind(rowId, createdAt, outcome);
		const now = Date.now();
		await track.db.batch([
			insert("stuck-external-audit", "started", now - 10 * 60 * 1000),
			insert("running-external-audit", "started", now - 60 * 1000),
		]);
		await track.runScheduled();
		const stuck = await track.db
			.prepare("SELECT outcome, finished_at FROM external_mcp_audit WHERE id = ?")
			.bind("stuck-external-audit")
			.first<{ outcome: string; finished_at: number | null }>();
		expect(stuck?.outcome).toBe("error");
		expect(stuck?.finished_at).not.toBeNull();
		const running = await track.db
			.prepare("SELECT outcome, finished_at FROM external_mcp_audit WHERE id = ?")
			.bind("running-external-audit")
			.first<{ outcome: string; finished_at: number | null }>();
		expect(running?.outcome).toBe("started");
		expect(running?.finished_at).toBeNull();
	});

	it("leaves a person and their workspace alone", async () => {
		await track.runScheduled();
		expect(await has("user", "someone")).toBe(true);
		expect(await has("organization", "prunable")).toBe(true);
	});

	it("gets through more than one batch", async () => {
		// One statement, not one for each row: preparing 2,500 through the test's connection takes long
		// enough when other suites are busy that the connection is lost before they can be sent.
		await track.db
			.prepare(
				`WITH RECURSIVE row(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM row WHERE n < 2500)
				INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at)
				SELECT 'batch-' || n, 'someone', 'something', ?1, ?1, ?1 FROM row`,
			)
			.bind(past())
			.run();
		await track.runScheduled();
		const left = await track.db
			.prepare("SELECT COUNT(*) AS count FROM verification WHERE id LIKE 'batch-%'")
			.first<{ count: number }>();
		expect(left?.count).toBe(0);
	});
});

describe("the schedule", () => {
	const config = resolve(import.meta.dirname, "../../../wrangler.jsonc");

	// A handler with no schedule never runs, and nothing would say so: the tables just keep growing.
	it.each([
		["a self-hosted deployment", undefined, "23 3 * * *"],
		["staging", "staging", "23 3 * * *"],
		["the demo", "demo", "*/10 * * * *"],
	])("runs on %s", (_name, env, cron) => {
		expect(unstable_readConfig({ config, env }).triggers.crons).toEqual([cron]);
	});
});
