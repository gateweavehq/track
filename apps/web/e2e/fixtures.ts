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
 * browser context therefore presents a harmless test-only mark, which the reverse proxy in
 * e2e/server.mjs turns into Cloudflare's trusted header before the Worker. No route is installed:
 * Playwright routes disable the HTTP cache whose behavior the performance budgets measure.
 */
function clientAddressMark() {
	const octet = () => Math.floor(Math.random() * 256);
	return { "x-track-e2e-client": `10.${octet()}.${octet()}.${1 + (octet() % 254)}` };
}

export const test = base.extend<{ network: Network; nothingRefused: undefined }>({
	context: async ({ browser, contextOptions, baseURL }, use) => {
		const context = await browser.newContext({
			...contextOptions,
			baseURL,
			extraHTTPHeaders: { ...contextOptions?.extraHTTPHeaders, ...clientAddressMark() },
		});
		await use(context);
		await context.close();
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
	return browser.newContext({
		...options,
		extraHTTPHeaders: { ...options.extraHTTPHeaders, ...clientAddressMark() },
	});
}
