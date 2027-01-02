// Starts the built app for the end-to-end tests: one preview for each Playwright worker, from port
// 4711 (or TRACK_E2E_PORT) up, each with its own empty local database (own-servers.ts). It runs from
// Playwright's `webServer`, so it works the same on a laptop and in CI, where there is no .dev.vars.
// Run e2e/build.mjs first.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request as upstreamRequest } from "node:http";
import { connect } from "node:net";
import { resolve } from "node:path";
import { serverPort, startServers } from "./own-servers.ts";
import { provider } from "./provider.mjs";
import { BASE_PORT, PROVIDER_PORT, ROOT, stateOf, WORKERS } from "./servers.ts";

const turnstileTestKeys = JSON.parse(
	readFileSync(resolve(ROOT, "src/lib/turnstile-test-keys.json"), "utf8"),
);

// One provider for every server: who signs in is in the browser's own cookie, so it keeps nothing
// that two tests could share.
provider.listen(PROVIDER_PORT, "localhost");

// Keep clear of the test provider (+40) and leave room between concurrent custom ports.
const previewPort = (port) => port + 10;

/**
 * Stands in front of a server as Cloudflare's edge does: it turns the mark of a test's browser
 * (fixtures.ts) into the trusted client address.
 */
function startProxy(port) {
	const backend = previewPort(port);
	const proxy = createServer((incoming, response) => {
		const headers = { ...incoming.headers };
		const client = headers["x-track-e2e-client"];
		delete headers["x-track-e2e-client"];
		if (typeof client === "string") headers["cf-connecting-ip"] = client;
		const outgoing = upstreamRequest(
			{
				host: "localhost",
				port: backend,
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
		const upstream = connect(backend, "localhost");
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
}
for (let index = 0; index < WORKERS; index++) startProxy(serverPort(BASE_PORT, index));

await startServers({
	root: ROOT,
	count: WORKERS,
	basePort: BASE_PORT,
	previewPort,
	state: stateOf,
	settings: (port) => ({
		// Only the secret matters; the app runs with email off. A Worker without it serves nothing, so
		// the tests have their own wherever they run. The .dev.vars at the repository root is left alone.
		secrets: [
			`BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}`,
			`TURNSTILE_SITE_KEY=${turnstileTestKeys.alwaysPass.siteKey}`,
			`TURNSTILE_SECRET_KEY=${turnstileTestKeys.alwaysPass.secretKey}`,
			"GATEWEAVE_ENVIRONMENT=local",
		],
		config: (built) => {
			built.vars = {
				...built.vars,
				// Pinned, which is what turns /mcp and its external façade on, so a test can play an agent.
				BETTER_AUTH_URL: `http://localhost:${port}`,
				OIDC_ISSUER: `http://localhost:${PROVIDER_PORT}`,
			};
		},
	}),
});
