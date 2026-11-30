import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";
import { createIssue, issueRow, startWorkspace, unique } from "./helpers";

test("sign-in and issue list have no axe violations", async ({ page }) => {
	await page.goto("/login");
	await expect(page.locator("main")).toBeVisible();

	const signIn = await new AxeBuilder({ page }).analyze();
	expect.soft(signIn.violations, "Sign-in page accessibility").toEqual([]);

	const { slug } = await startWorkspace(page);
	const title = unique("Accessibility check");
	await createIssue(page, title);
	await expect(issueRow(page, title)).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`/${slug}/team/ENG`));
	await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, {
		timeout: 10_000,
	});

	const issueList = await new AxeBuilder({ page }).analyze();
	expect.soft(issueList.violations, "Issue list accessibility").toEqual([]);
});
