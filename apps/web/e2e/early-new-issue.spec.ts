import type { BrowserContext, Page } from "@playwright/test";
import { expect, newBrowserContext, test } from "./fixtures";
import { createWorkspace, signUp, startWorkspace } from "./helpers";

// Pressing "New issue" while the workspace is still loading. Nothing says yet which teams there
// are, so it must wait for them, and not take an empty list for a workspace without a team.

/** Opens a path signed in, on a device without a copy, and holds the workspace's data back. */
async function openLoading(
	from: BrowserContext,
	make: (options: object) => Promise<BrowserContext>,
	path: string,
): Promise<{ page: Page; arrive: () => void; close: () => Promise<void> }> {
	const context = await make({
		storageState: { cookies: await from.cookies(), origins: [] },
		serviceWorkers: "block",
	});
	let arrive = () => {};
	const held = new Promise<void>((resolve) => {
		arrive = resolve;
	});
	await context.route(/\/api\/sync\/[^/]+\/snapshot/, async (route) => {
		await held;
		await route.continue();
	});
	const page = await context.newPage();
	await page.goto(path);
	await expect(page.getByRole("main").getByText("Loading…")).toBeVisible();
	return { page, arrive, close: () => context.close() };
}

const PHONE = { viewport: { width: 360, height: 740 } };

for (const way of ["button", "shortcut", "command menu", "phone"] as const) {
	test(`a new issue asked for early, by the ${way}, opens when the workspace is there`, async ({
		page: first,
		context,
		browser,
		baseURL,
	}) => {
		const { slug } = await startWorkspace(first);
		const { page, arrive, close } = await openLoading(
			context,
			(options) =>
				newBrowserContext(browser, { ...options, baseURL, ...(way === "phone" ? PHONE : {}) }),
			`/${slug}/team/ENG`,
		);
		if (way === "phone") await page.getByRole("button", { name: "Open menu" }).click();
		const button = page.getByRole("button", { name: "New issue" });
		if (way === "shortcut") await page.keyboard.press("c");
		else if (way === "command menu") {
			await page.getByRole("button", { name: "Search" }).click();
			await page.getByRole("option", { name: "Create issue" }).click();
		} else await button.click();

		await expect(button).toContainText("Loading…");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		arrive();
		const dialog = page.getByRole("dialog", { name: "New issue" });
		await expect(dialog.getByLabel("Title")).toBeFocused();
		await expect(dialog).toContainText("ENG");
		await close();
	});
}

test("a workspace without a team still offers to make one", async ({
	page: first,
	context,
	browser,
	baseURL,
}) => {
	await signUp(first);
	const { slug } = await createWorkspace(first);
	const { page, arrive, close } = await openLoading(
		context,
		(options) => newBrowserContext(browser, { ...options, baseURL }),
		`/${slug}`,
	);
	await page.getByRole("button", { name: "New issue" }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	arrive();
	await expect(page.getByRole("dialog", { name: "New team" })).toBeVisible();
	await close();
});
