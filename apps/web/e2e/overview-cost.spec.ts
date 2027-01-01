/**
 * What the status-boards section costs the opening of the overview (AGT-363), once with no
 * boards — as every overview was before them — and once with eight full ones. Median of five
 * openings, navigation start to the marker text on screen. Reported in the pull request;
 * nothing here fails a budget, it measures.
 */
import { test } from "./fixtures";
import { startWorkspace } from "./helpers";

const RUNS = 5;

test("cost of opening the overview, without and with boards", async ({ page, request }) => {
	const { slug } = await startWorkspace(page);
	const origin = new URL(page.url()).origin;

	const open = async (marker: string) => {
		const times: number[] = [];
		for (let n = 0; n < RUNS; n++) {
			const started = Date.now();
			await page.goto(`/${slug}/overview`);
			await page.getByText(marker).first().waitFor();
			times.push(Date.now() - started);
		}
		times.sort((a, b) => a - b);
		return times[Math.floor(times.length / 2)] ?? 0;
	};

	const before = await open("No question waits for your answer.");

	await page.goto(`/${slug}/settings/status-keys`);
	await page.getByRole("button", { name: "New key" }).click();
	const secret = (await page.locator("code", { hasText: "gwb_" }).first().textContent())?.trim();
	const rows = Array.from({ length: 40 }, (_, n) => ({
		state: "ok",
		title: `Row ${n} of the section, with some words in it`,
	}));
	const sections = Array.from({ length: 6 }, (_, n) => ({ title: `Section ${n}`, rows }));
	for (let b = 0; b < 8; b++) {
		const posted = await request.post(`${origin}/api/v1/status-boards/board-${b}`, {
			headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
			data: { title: `Board ${b}`, asOf: Date.now(), sections },
		});
		if (posted.status() !== 200) throw new Error(`post ${b}: ${posted.status()}`);
	}
	const after = await open("Board 0");
	console.log(`OVERVIEW-COST before(no boards)=${before}ms after(8 full boards)=${after}ms`);
});
