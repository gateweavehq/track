import { expect, test } from "./fixtures";
import { createIssue, startWorkspace, syncBadge, unique } from "./helpers";

test("a rule preview uses the issue still shown after the selected issue is archived", async ({
	page,
	context,
}) => {
	const { slug } = await startWorkspace(page);
	const first = unique("Archive this");
	const second = unique("Keep this");
	await createIssue(page, first);
	await createIssue(page, second);
	await expect(syncBadge(page)).toHaveText("Live");
	for (const key of ["ENG-1", "ENG-2"]) {
		await page.goto(`/${slug}/issue/${key}`);
		const body = `Existing comment on ${key}.`;
		await page.getByRole("textbox", { name: "Comment", exact: true }).fill(body);
		await page.getByRole("button", { name: "Comment", exact: true }).click();
		await expect(page.getByRole("article", { name: /^Comment by/ })).toContainText(body);
		await expect(syncBadge(page)).toHaveText("Live");
	}
	await page.goto(`/${slug}/settings/rules`);
	await page.getByRole("button", { name: "Create rule", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Create a rule" });
	await dialog.getByRole("combobox", { name: "Action to add" }).selectOption("comment");
	const addAction = dialog.getByRole("button", { name: "Add action" });
	const comments = dialog.getByRole("textbox", { name: "Comment text" });
	await addAction.click();
	await addAction.click();
	await comments.nth(0).fill("Preview for {{key}}.");
	await comments.nth(1).fill("Second draft comment for {{key}}.");

	const preview = dialog.getByRole("region", { name: "Preview on a current issue" });
	const issue = preview.getByRole("combobox", { name: "Issue", exact: true });
	const run = preview.getByRole("button", { name: "Preview rule", exact: true });
	await issue.selectOption({ label: `ENG-1 — ${first}` });
	await run.click();
	await expect(preview.getByText("Preview for ENG-1.")).toBeVisible();

	const other = await context.newPage();
	try {
		const posted = other.getByRole("article", { name: /^Comment by/ });
		await other.goto(`/${slug}/issue/ENG-1`);
		await expect(posted).toHaveText([/Existing comment on ENG-1\./]);
		const properties = other.getByRole("complementary", { name: "Properties" });
		await properties.getByRole("button", { name: /^Backlog/ }).click();
		await other.getByRole("option", { name: "Done" }).click();
		await other.getByRole("button", { name: "Archive issue" }).click();
		await expect(other.getByRole("status").filter({ hasText: /^Archived/ })).toBeVisible();

		await expect(issue.locator("option:checked")).toHaveText(`ENG-2 — ${second}`);
		await expect(preview.getByText("Preview for ENG-1.")).toHaveCount(0);
		await run.click();
		await expect(preview.getByRole("listitem")).toHaveText([
			/Preview for ENG-2\./,
			/Second draft comment for ENG-2\./,
		]);

		await other.goto(`/${slug}/issue/ENG-2`);
		await expect(posted).toHaveText([/Existing comment on ENG-2\./]);
		await properties.getByRole("button", { name: /^Backlog/ }).click();
		await other.getByRole("option", { name: "Done" }).click();
		await expect(issue.locator("option:checked")).toHaveText(`ENG-2 — ${second}`);
		await expect(preview.getByRole("listitem")).toHaveCount(0);
	} finally {
		await other.close();
	}
});
