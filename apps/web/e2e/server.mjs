// Starts the built app for the end-to-end tests: `vite preview` on port 4711, or TRACK_E2E_PORT as
// playwright.config.ts reads it, with its own empty local database. It runs from Playwright's
// `webServer`, so it works the same on a laptop and in CI, where there is no .dev.vars. Run
// `vite build` first.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as upstreamRequest } from "node:http";
import { connect } from "node:net";
import { resolve } from "node:path";
import { PROVIDER_PORT, provider } from "./provider.mjs";

const root = resolve(import.meta.dirname, "..");
process.chdir(root);
const turnstileTestKeys = JSON.parse(
	readFileSync(resolve(root, "src/lib/turnstile-test-keys.json"), "utf8"),
);

// Kept apart from `bun run dev` data, and wiped on every start so each run begins empty.
// TRACK_E2E_STATE_DIR puts it elsewhere: CI's perf job keeps it in memory (see ci.yml).
const state = process.env.TRACK_E2E_STATE_DIR
	? resolve(process.env.TRACK_E2E_STATE_DIR)
	: resolve(root, ".wrangler", "e2e-state");
rmSync(state, { recursive: true, force: true });

// Only the secret matters; the app runs with email off. A preview reads it from beside the built
// Worker, where a build leaves a copy of .dev.vars if there is one, and CI has none. A Worker without
// it serves nothing, so the tests have their own wherever they run. The .dev.vars at the repository
// root is left alone.
writeFileSync(
	resolve(root, "dist/server/.dev.vars"),
	`BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}\n` +
		`TURNSTILE_SITE_KEY=${turnstileTestKeys.alwaysPass.siteKey}\n` +
		`TURNSTILE_SECRET_KEY=${turnstileTestKeys.alwaysPass.secretKey}\n` +
		"GATEWEAVE_ENVIRONMENT=local\n",
);

// Run the tools with this Node, not through a shell: Playwright stops the server by killing this
// process, and a shell in between would leave the server running (and Playwright waiting).
const migrated = spawnSync(
	process.execPath,
	[
		resolve(root, "node_modules/wrangler/bin/wrangler.js"),
		...["d1", "migrations", "apply", "DB", "--local", "--persist-to", state],
	],
	{ stdio: "inherit" },
);
if (migrated.status !== 0) process.exit(migrated.status ?? 1);

provider.listen(PROVIDER_PORT, "localhost");

const port = Number(process.env.TRACK_E2E_PORT) || 4711;
// Keep clear of the test provider (+40) and leave room between concurrent custom ports.
const backendPort = port + 10;
const proxy = createServer((incoming, response) => {
	const headers = { ...incoming.headers };
	const client = headers["x-track-e2e-client"];
	delete headers["x-track-e2e-client"];
	if (typeof client === "string") headers["cf-connecting-ip"] = client;
	const outgoing = upstreamRequest(
		{
			host: "localhost",
			port: backendPort,
			method: incoming.method,
			path: incoming.url,
			headers,
		},
		(upstream) => {
			response.writeHead(upstream.statusCode ?? 502, upstream.headers);
			upstream.pipe(response);
		},
	);
	outgoing.on("error", () => {
		if (!response.headersSent) response.writeHead(502);
		response.end();
	});
	incoming.pipe(outgoing);
});
proxy.on("upgrade", (incoming, socket, head) => {
	const headers = { ...incoming.headers };
	const client = headers["x-track-e2e-client"];
	delete headers["x-track-e2e-client"];
	if (typeof client === "string") headers["cf-connecting-ip"] = client;
	const upstream = connect(backendPort, "localhost");
	upstream.on("connect", () => {
		const lines = [`${incoming.method} ${incoming.url} HTTP/1.1`];
		for (const [name, value] of Object.entries(headers)) {
			if (value !== undefined)
				lines.push(`${name}: ${Array.isArray(value) ? value.join(", ") : value}`);
		}
		upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
		if (head.length) upstream.write(head);
		socket.pipe(upstream);
		upstream.pipe(socket);
	});
	upstream.on("error", () => socket.destroy());
	socket.on("error", () => upstream.destroy());
});
proxy.listen(port, "localhost");

const server = spawn(
	process.execPath,
	[
		resolve(root, "node_modules/vite/bin/vite.js"),
		"preview",
		"--port",
		String(backendPort),
		"--strictPort",
	],
	{ stdio: "inherit", env: { ...process.env, TRACK_STATE_DIR: state } },
);

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
server.on("exit", (code) => process.exit(code ?? 0));
