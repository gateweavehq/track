import { expect, newBrowserContext, test } from "./fixtures";
import {
	createIssue,
	signUp,
	startWorkspace,
	syncBadge,
	unique,
	waitForServiceWorker,
} from "./helpers";

// The smallest PNG there is: one transparent pixel.
const PIXEL = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
	"base64",
);

// A 16×16 black VP9 frame, small enough to keep here and enough for Chromium to read metadata.
const CLIP = Buffer.from(
	"GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJ4EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEiTbuMU6uEHFO7a1OsggJi7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNTguNzYuMTAwV0GNTGF2ZjU4Ljc2LjEwMESJiEBpAAAAAAAAFlSua8WuAQAAAAAAADzXgQFzxYjrHqrNeRKyZJyBACK1nIN1bmSGhVZfVlA5g4EBI+ODhAJiWgDgAQAAAAAAAAmwgRC6gRCagQISVMNnQJ5zcwEAAAAAAAAnY8CAZ8gBAAAAAAAAGkWjh0VOQ09ERVJEh41MYXZmNTguNzYuMTAwc3MBAAAAAAAAY2PAi2PFiOseqs15ErJkZ8gBAAAAAAAAJkWjh0VOQ09ERVJEh5lMYXZjNTguMTM0LjEwMCBsaWJ2cHgtdnA5Z8iiRaOIRFVSQVRJT05Eh5QwMDowMDowMC4yMDAwMDAwMDAAAB9DtnVAlueBAKO9gQAAgIJJg0IAAPAA9gY4JBwYSgAAIEAAIpv//5V29t/0rJIV6+83T8qAkchIzbj8ppDSUIBEwUeNuAQAAKOTgQAoAIYAQJKcSFAAAANwAABCQKOTgQBQAIYAQJKcQE7gAANwAABCQKOTgQB4AIYAQJKcSFAAAANwAABCQKOTgQCgAIYAQJKcOE1AAANwAABCQBxTu2uRu4+zgQC3iveBAfGCAcbwgQM=",
	"base64",
);

test("descriptions and comments are Markdown, with files attached to them", async ({
	page,
	browser,
}) => {
	const { slug } = await startWorkspace(page);
	await createIssue(page, unique("Fix the export"));
	await page.goto(`/${slug}/issue/ENG-1`);

	// Written as Markdown, the description shows formatted once the editor closes.
	const description = page.getByRole("textbox", { name: "Description" });
	await description.fill("Steps:\n\n1. Open **settings**\n2. Press `Export`\n");
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Attach files to the description" }).click();
	await (await chooser).setFiles({
		name: "broken export.png",
		mimeType: "image/png",
		buffer: PIXEL,
	});
	await expect(page.getByText("Attached broken export.png")).toBeVisible();
	await expect(description).toHaveValue(
		/!\[broken export\.png\]\(\/api\/files\/.+\/broken%20export\.png\)/,
	);
	const videoChooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Attach files to the description" }).click();
	await (await videoChooser).setFiles({
		name: "walkthrough.webm",
		mimeType: "video/webm",
		buffer: CLIP,
	});
	await expect(page.getByText("Attached walkthrough.webm")).toBeVisible();
	await expect(description).toHaveValue(
		/\[walkthrough\.webm\]\(\/api\/files\/.+\/walkthrough\.webm "video\/webm"\)/,
	);
	await description.press("Escape");

	await expect(page.locator("strong", { hasText: "settings" })).toBeVisible();
	await expect(page.locator("code", { hasText: "Export" })).toBeVisible();
	const image = page.getByRole("img", { name: "broken export.png" });
	await expect(image).toBeVisible();
	await expect
		.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
		.toBe(1);
	const imageUrl = new URL((await image.getAttribute("src")) ?? "", page.url()).toString();
	const describedVideo = page.locator("video").first();
	await expect(describedVideo).toBeVisible();
	await expect
		.poll(() => describedVideo.evaluate((element: HTMLVideoElement) => element.readyState))
		.toBeGreaterThanOrEqual(1);

	// The edit button, or a click in the text, opens the editor again.
	await page.getByRole("button", { name: "Edit description" }).click();
	await expect(description).toBeFocused();
	await description.press("Escape");

	// A comment takes a file the same way: a video plays in place and other files are links.
	const comment = page.getByRole("textbox", { name: "Comment", exact: true });
	await comment.fill("Logs from **today**:");
	const commentChooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Attach files to the comment" }).click();
	await (await commentChooser).setFiles({
		name: "export.log",
		mimeType: "text/plain",
		buffer: Buffer.from("error: the export timed out\n"),
	});
	await expect(page.getByText("Attached export.log")).toBeVisible();
	const commentVideoChooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Attach files to the comment" }).click();
	await (await commentVideoChooser).setFiles({
		name: "walkthrough.webm",
		mimeType: "video/webm",
		buffer: CLIP,
	});
	await expect(page.getByText("Attached walkthrough.webm")).toBeVisible();
	await page.getByRole("button", { name: "Comment", exact: true }).click();
	const posted = page.getByRole("article", { name: /^Comment by/ });
	await expect(posted.locator("strong", { hasText: "today" })).toBeVisible();
	const log = posted.getByRole("link", { name: "export.log" });
	await expect(log).toHaveAttribute("target", "_blank");
	await expect(posted.locator("video")).toBeVisible();
	const logUrl = new URL((await log.getAttribute("href")) ?? "", page.url());
	const logResponse = await page.request.get(logUrl.toString());
	expect(await logResponse.text()).toBe("error: the export timed out\n");
	await expect(syncBadge(page)).toHaveText("Live");

	// Someone outside the workspace cannot open its files, even with the link.
	const outsiderContext = await newBrowserContext(browser);
	try {
		const outsider = await outsiderContext.newPage();
		await signUp(outsider);
		expect((await outsider.request.get(imageUrl)).status()).toBe(404);
	} finally {
		await outsiderContext.close();
	}
});

test("a file attached offline waits on the device and uploads when the connection returns", async ({
	page,
	network,
}) => {
	const { slug } = await startWorkspace(page);
	await createIssue(page, unique("Fix the export"));
	await page.goto(`/${slug}/issue/ENG-1`);
	await waitForServiceWorker(page);
	// The new page shows the issue first: one that goes offline before it has it never will.
	const comment = page.getByRole("textbox", { name: "Comment", exact: true });
	await expect(comment).toBeVisible();

	await network.goOffline();
	await expect(syncBadge(page)).toContainText("Offline");
	await comment.fill("Seen offline:");
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Attach files to the comment" }).click();
	await (await chooser).setFiles({ name: "offline.png", mimeType: "image/png", buffer: PIXEL });
	await expect(page.getByText("offline.png will upload when you are back online")).toBeVisible();
	const videoChooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Attach files to the comment" }).click();
	await (await videoChooser).setFiles({
		name: "offline.webm",
		mimeType: "video/webm",
		buffer: CLIP,
	});
	const videoNotice = page
		.getByRole("region", { name: "Offline attachment notices" })
		.locator("[data-sonner-toast]")
		.filter({ hasText: "offline.webm will upload when you are back online" });
	const submit = page.getByRole("button", { name: "Comment", exact: true });
	await expect(videoNotice).toBeVisible();
	await expect(videoNotice).toHaveAttribute("data-y-position", "top");
	await expect(videoNotice).toHaveAttribute("data-x-position", "center");
	await submit.scrollIntoViewIfNeeded();
	await expect(videoNotice).toHaveCSS("opacity", "1");
	const noticeBounds = await videoNotice.boundingBox();
	const submitBounds = await submit.boundingBox();
	if (!noticeBounds || !submitBounds) throw new Error("The notice and Comment must be visible");
	expect(noticeBounds.y + noticeBounds.height).toBeLessThan(submitBounds.y);
	await expect(comment).toHaveValue(/!\[offline\.png\]\(\/api\/files\/.+\/offline\.png\)/);
	await expect(comment).toHaveValue(
		/\[offline\.webm\]\(\/api\/files\/.+\/offline\.webm "video\/webm"\)/,
	);
	await submit.click();

	// The comment shows the picture from the device's copy, and says it is waiting.
	const posted = page.getByRole("article", { name: /^Comment by/ });
	const image = posted.getByRole("img", { name: "offline.png" });
	await expect
		.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
		.toBe(1);
	const video = posted.locator("video");
	await expect(video).toBeVisible();
	expect((await video.getAttribute("src")) ?? "").toMatch(/^blob:/);
	await expect(posted.getByText("(waiting to upload)")).toHaveCount(2);

	// The files are kept on the device, not just in memory.
	await page.reload();
	await expect(posted.getByText("(waiting to upload)")).toHaveCount(2);

	await network.goOnline();
	await expect(posted.getByText("(waiting to upload)")).toHaveCount(0);
	await expect(syncBadge(page)).toHaveText("Live");
	const src = (await image.getAttribute("src")) ?? "";
	expect(src).toMatch(/^\/api\/files\//);
	const response = await page.request.get(new URL(src, page.url()).toString());
	expect(response.status()).toBe(200);
	expect(Buffer.from(await response.body()).equals(PIXEL)).toBe(true);
	const videoSrc = (await video.getAttribute("src")) ?? "";
	expect(videoSrc).toMatch(/^\/api\/files\//);
	const videoResponse = await page.request.get(new URL(videoSrc, page.url()).toString());
	expect(videoResponse.status()).toBe(200);
	expect(Buffer.from(await videoResponse.body()).equals(CLIP)).toBe(true);
});
