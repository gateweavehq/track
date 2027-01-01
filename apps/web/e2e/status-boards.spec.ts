/**
 * The status boards a program posts, as a member reads them on the overview (AGT-363):
 * attention first, the time in words, sections that fold, at phone width and at desktop width.
 */
import { expect, test } from "./fixtures";
import { startWorkspace, unique } from "./helpers";

function boardBody() {
	return {
		title: "Nightly import",
		asOf: Date.now(),
		sections: [
			{
				title: "Steps",
				rows: [
					{ state: "ok", title: "Read the feed" },
					{
						state: "attention",
						title: "Write the rows",
						detail: "Twelve rows refused",
						since: Date.now() - 10 * 60_000,
					},
					{ state: "working", title: "Tell the desk" },
				],
			},
		],
	};
}

test("a posted board shows on the overview, attention first, at phone and desktop width", async ({
	page,
	request,
}, testInfo) => {
	const { slug } = await startWorkspace(page);
	const origin = new URL(page.url()).origin;

	// Mint a key through the settings, as an admin would.
	await page.goto(`/${slug}/settings/status-keys`);
	await page.getByRole("button", { name: "New key" }).click();
	const secret = (await page.locator("code", { hasText: "gwb_" }).first().textContent())?.trim();
	expect(secret).toMatch(/^gwb_/);

	// The program posts its board with it.
	const posted = await request.post(`${origin}/api/v1/status-boards/nightly-import`, {
		headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
		data: boardBody(),
	});
	expect(posted.status()).toBe(200);

	await page.goto(`/${slug}/overview`);
	const boards = page.getByRole("region", { name: "Status boards" });
	await expect(boards.getByText("Nightly import")).toBeVisible();
	// Attention first: the row that needs it leads the section, whatever order the post had.
	const rows = boards.getByRole("listitem");
	await expect(rows.first()).toContainText("Write the rows");
	await expect(rows.first()).toContainText("Needs attention");
	await expect(boards.getByText("Twelve rows refused")).toBeVisible();
	// The time in words, and never the colour alone: every state is a word.
	await expect(boards.getByText("just now").first()).toBeVisible();
	await expect(boards.getByText(/since .* ago/)).toBeVisible();
	await expect(boards.getByText("Working", { exact: true })).toBeVisible();

	// The phone layout's menu starts closed only on a fresh load at that width.
	await page.setViewportSize({ width: 390, height: 760 });
	await page.reload();
	await expect(boards.getByText("Nightly import")).toBeVisible();
	await page.screenshot({
		path: testInfo.outputPath("overview-boards-390.png"),
		fullPage: true,
	});
	// No sideways scrolling at phone width.
	const sideways = await page.evaluate(
		() => document.documentElement.scrollWidth > document.documentElement.clientWidth,
	);
	expect(sideways).toBe(false);

	await page.setViewportSize({ width: 1280, height: 800 });
	await page.screenshot({
		path: testInfo.outputPath("overview-boards-1280.png"),
		fullPage: true,
	});
});

test("an admin removes a board from the overview", async ({ page, request }) => {
	const { slug } = await startWorkspace(page);
	const origin = new URL(page.url()).origin;
	await page.goto(`/${slug}/settings/status-keys`);
	await page.getByRole("button", { name: "New key" }).click();
	const secret = (await page.locator("code", { hasText: "gwb_" }).first().textContent())?.trim();
	await request.post(`${origin}/api/v1/status-boards/${unique("board")}`, {
		headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
		data: boardBody(),
	});
	await page.goto(`/${slug}/overview`);
	const boards = page.getByRole("region", { name: "Status boards" });
	await expect(boards.getByText("Nightly import")).toBeVisible();
	await boards.getByRole("button", { name: "Remove" }).click();
	await expect(boards.getByText("Nightly import")).toBeHidden();
});
