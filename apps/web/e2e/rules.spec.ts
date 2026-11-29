import { expect, test } from "./fixtures";
import { createIssue, issueRow, startWorkspace, syncBadge, unique } from "./helpers";

test("a rule made in settings answers a new issue as itself, and pauses", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	const title = unique("Test the exporter");

	// A recipe opens the dialog filled in; saving it makes the rule.
	await page.goto(`/${slug}/settings/rules`);
	await page.getByRole("button", { name: "Welcome new issues" }).click();
	const dialog = page.getByRole("dialog", { name: "Create a rule" });
	await expect(dialog.getByLabel("Name")).toHaveValue("Welcome new issues");
	await dialog.getByRole("button", { name: "Create rule" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText("When an issue is created: comment from a template.")).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");

	// A new issue gets the rule's comment, written as the rule.
	await page.goto(`/${slug}/team/ENG`);
	await createIssue(page, title);
	await issueRow(page, title).click();
	const comment = page.getByRole("article", { name: "Comment by Rule Welcome new issues" });
	await expect(comment).toBeVisible();
	await expect(comment).toContainText("ENG-1");

	// The log says the rule fired, and links the issue.
	await page.goto(`/${slug}/settings/rules`);
	await page.getByRole("button", { name: "Log" }).click();
	const log = page.getByRole("dialog", { name: /Welcome new issues — log/ });
	await expect(log.getByText("did its actions")).toBeVisible();
	await expect(log.getByRole("link", { name: "ENG-1" })).toBeVisible();
	await page.keyboard.press("Escape");

	// Paused, it answers no more.
	await page.getByRole("button", { name: "Pause", exact: true }).click();
	await expect(page.getByText("paused")).toBeVisible();
	await page.goto(`/${slug}/team/ENG`);
	await createIssue(page, unique("Unanswered"));
	await page.goto(`/${slug}/issue/ENG-2`);
	await expect(
		page.getByRole("article", { name: "Comment by Rule Welcome new issues" }),
	).toHaveCount(0);
});
