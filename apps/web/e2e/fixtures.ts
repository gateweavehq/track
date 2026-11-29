import {
	type Browser,
	type BrowserContext,
	type BrowserContextOptions,
	test as base,
	expect,
} from "@playwright/test";
import { Network } from "./network";

/**
 * Better Auth limits sign-ups and sign-ins to a few per 10 seconds per client address, and
 * identifies the client by Cloudflare's `cf-connecting-ip` header. Every request in a local run
 * comes from one address, so tests that sign up in parallel would be throttled (429). Each
 * browser context therefore presents itself as a different client, as real people would. The
 * Cloudflare-owned header goes only to the local server: `extraHTTPHeaders` would also send it to
 * Turnstile itself, which refuses it.
 */
async function sendAsOneClient(context: BrowserContext, origin: string) {
	const octet = () => Math.floor(Math.random() * 256);
	const headers = { "cf-connecting-ip": `10.${octet()}.${octet()}.${1 + (octet() % 254)}` };
	await context.route(
		(url) => url.origin === origin,
		async (route) => {
			await route.continue({ headers: { ...route.request().headers(), ...headers } });
		},
	);
}

const serverOrigin = `http://localhost:${Number(process.env.TRACK_E2E_PORT) || 4711}`;

export const test = base.extend<{ network: Network; nothingRefused: undefined }>({
	context: async ({ context, baseURL }, use) => {
		await sendAsOneClient(context, new URL(baseURL ?? serverOrigin).origin);
		await use(context);
	},
	network: async ({ context }, use) => {
		await use(await Network.attach(context));
	},
	// A script a page's policy blocks leaves a page that can look right and do nothing, and the Worker
	// tests see the same HTML either way. So in every test here, a refusal is a failure.
	nothingRefused: [
		async ({ context }, use) => {
			const refused: string[] = [];
			context.on("console", (message) => {
				if (message.text().includes("Content Security Policy")) refused.push(message.text());
			});
			await use(undefined);
			expect(refused).toEqual([]);
		},
		{ auto: true },
	],
});

export { expect };

/** A second, separate browser: its own storage, cookies and client address. */
export async function newBrowserContext(
	browser: Browser,
	options: BrowserContextOptions = {},
): Promise<BrowserContext> {
	const context = await browser.newContext(options);
	await sendAsOneClient(context, new URL(options.baseURL ?? serverOrigin).origin);
	return context;
}
