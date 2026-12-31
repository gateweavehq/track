import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkProductionTurnstile } from "./check-production-turnstile.mjs";

const listing =
	(...names) =>
	() => ({
		status: 0,
		stdout: JSON.stringify(names.map((name) => ({ name, type: "secret_text" }))),
		stderr: "",
	});
const check = (run, vars = {}) => checkProductionTurnstile({ run, vars });

test("passes with both keys as secrets", () => {
	assert.deepEqual(check(listing("TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY")), []);
});

test("takes the site key from a plain-text variable", () => {
	const vars = { TURNSTILE_SITE_KEY: "0x4AAAAAAB-real" };
	assert.deepEqual(check(listing("TURNSTILE_SECRET_KEY"), vars), []);
});

test("names each missing key", () => {
	assert.deepEqual(check(listing()), ["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"]);
	assert.deepEqual(check(listing("TURNSTILE_SITE_KEY")), ["TURNSTILE_SECRET_KEY"]);
	assert.deepEqual(check(listing("TURNSTILE_SECRET_KEY"), { TURNSTILE_SITE_KEY: "" }), [
		"TURNSTILE_SITE_KEY",
	]);
});

test("does not take the secret key from a plain-text variable", () => {
	const vars = { TURNSTILE_SECRET_KEY: "in-the-open" };
	assert.deepEqual(check(listing("TURNSTILE_SITE_KEY"), vars), ["TURNSTILE_SECRET_KEY"]);
});

test("counts every key as missing on a Worker that does not exist", () => {
	const run = () => ({
		status: 1,
		stdout: "",
		stderr: 'Worker "gateweave-track" (env: cloud) not found.',
	});
	assert.deepEqual(check(run), ["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"]);
});

test("fails when the secrets cannot be listed", () => {
	const run = () => ({ status: 1, stdout: "", stderr: "Authentication error" });
	assert.throws(() => check(run), /Could not list/);
});

test("the production release runs the check before it deploys", () => {
	const workflow = readFileSync(
		new URL("../.github/workflows/deploy.yml", import.meta.url),
		"utf8",
	);
	const production = workflow.slice(
		workflow.indexOf("\n  production:"),
		workflow.indexOf("\n  demo:"),
	);
	const checked = production.indexOf("node scripts/check-production-turnstile.mjs");
	assert.ok(checked > 0 && checked < production.indexOf("- name: Deploy"));
});
