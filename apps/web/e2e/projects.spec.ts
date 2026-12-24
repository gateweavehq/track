import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { createIssue, issueRow, startWorkspace, syncBadge, unique } from "./helpers";

/** The sidebar link, since a project's page links back to the list too. */
function projectsLink(page: Page) {
	return page.getByRole("complementary").getByRole("link", { name: "Projects" });
}

test("a project groups issues, and its progress shows on the projects page", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	const first = unique("Write the guide");
	await createIssue(page, first);
	await expect(issueRow(page, first)).toBeVisible();

	// No projects yet.
	await projectsLink(page).click();
	await expect(page).toHaveURL(`/${slug}/projects`);
	await expect(page.getByRole("heading", { name: "No projects yet" })).toBeVisible();

	// Create one. The app opens it.
	const name = unique("Launch");
	await page.getByRole("button", { name: "New project" }).first().click();
	const dialog = page.getByRole("dialog", { name: "New project" });
	await dialog.getByLabel("Name").fill(name);
	await dialog.getByRole("button", { name: "Create project" }).click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/project/[^/]+$`));
	await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
	await expect(page.getByRole("heading", { name: "No issues in this project" })).toBeVisible();

	// Set it on an issue from the issue page.
	await page.goto(`/${slug}/issue/ENG-1`);
	await page.getByRole("button", { name: "No project" }).click();
	await page.getByRole("option", { name }).click();
	await expect(page.getByRole("button", { name })).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");

	// The issue is on the project page, and a new issue made there starts in the project.
	await projectsLink(page).click();
	await page.getByRole("link", { name }).click();
	await expect(issueRow(page, first)).toBeVisible();
	const second = unique("Record a demo");
	await page.getByRole("button", { name: "New issue" }).first().click();
	const issueDialog = page.getByRole("dialog", { name: "New issue" });
	await expect(issueDialog.getByRole("button", { name })).toBeVisible();
	await issueDialog.getByLabel("Title").fill(second);
	await issueDialog.getByRole("button", { name: "Create issue" }).click();
	await expect(issueDialog).toBeHidden();
	await expect(issueRow(page, second)).toBeVisible();

	// Progress is done over all issues that are not canceled.
	await projectsLink(page).click();
	await expect(page.getByTestId("project-progress")).toHaveText("0/2");
	await page.goto(`/${slug}/issue/ENG-1`);
	await page.getByRole("button", { name: "Backlog" }).click();
	await page.getByRole("option", { name: "Done" }).click();
	await expect(syncBadge(page)).toHaveText("Live");
	await projectsLink(page).click();
	await expect(page.getByTestId("project-progress")).toHaveText("1/2");

	// Deleting the project (the creator is the owner) leaves its issues without one.
	await page.getByRole("link", { name }).click();
	await page.getByRole("button", { name: "Delete project" }).click();
	await page.getByRole("button", { name: "Delete project" }).last().click();
	await expect(page).toHaveURL(`/${slug}/projects`);
	await expect(page.getByRole("heading", { name: "No projects yet" })).toBeVisible();
	await page.goto(`/${slug}/issue/ENG-1`);
	await expect(page.getByRole("button", { name: "No project" })).toBeVisible();
});

test("on a project's board the details scroll away and the columns get the page", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1315, height: 881 });
	const { slug } = await startWorkspace(page);
	await projectsLink(page).click();
	await page.getByRole("button", { name: "New project" }).first().click();
	const dialog = page.getByRole("dialog", { name: "New project" });
	await dialog.getByLabel("Name").fill(unique("Launch"));
	await dialog.getByRole("button", { name: "Create project" }).click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/project/[^/]+$`));
	const titles = Array.from({ length: 12 }, (_, index) => unique(`Step ${index + 1}`));
	for (const title of titles) {
		await page.getByRole("button", { name: "New issue" }).first().click();
		const issue = page.getByRole("dialog", { name: "New issue" });
		await issue.getByLabel("Title").fill(title);
		await issue.getByRole("button", { name: "Create issue" }).click();
		await expect(issue).toBeHidden();
	}
	await page.getByRole("button", { name: "Board", exact: true }).click();
	const column = page.getByRole("region", { name: "Backlog" });
	await expect(column).toBeVisible();

	// The wheel over the project's details moves the page, up to the toolbar.
	const details = page.getByRole("heading", { level: 2, name: "Updates" });
	await details.hover();
	await page.mouse.wheel(0, 2000);
	await expect(details).not.toBeInViewport();
	await expect(page.getByLabel("Filter issues")).toBeInViewport();
	const box = await column.boundingBox();
	expect(box?.y).toBeGreaterThanOrEqual(48);
	expect(box?.height).toBeGreaterThan(881 * 0.75);

	// The column still scrolls on its own, down to its last card.
	const last = column.getByRole("link").last();
	await column.hover();
	await page.mouse.wheel(0, 5000);
	await expect(last).toBeInViewport({ ratio: 1 });
});

test("on a phone, the button that shows only a plus still says New issue", async ({ page }) => {
	await startWorkspace(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const button = page.locator("main header").first().getByRole("button").last();
	await expect(button).toHaveAccessibleName("New issue");
	await button.click();
	await expect(page.getByRole("dialog", { name: "New issue" })).toBeVisible();
});

test("on a narrow screen the title stays readable and no control leaves the header", async ({
	page,
}) => {
	const { slug } = await startWorkspace(page);
	await projectsLink(page).click();
	await page.getByRole("button", { name: "New project" }).first().click();
	const dialog = page.getByRole("dialog", { name: "New project" });
	await dialog.getByLabel("Name").fill("Launch the new website");
	await dialog.getByRole("button", { name: "Create project" }).click();
	await expect(page).toHaveURL(new RegExp(`/${slug}/project/[^/]+$`));

	const header = page.locator("main header").first();
	const title = header.getByRole("heading", { name: "Launch the new website" });
	for (const width of [320, 360, 390, 640, 1024, 1280]) {
		await page.setViewportSize({ width, height: 760 });
		await expect(header.getByRole("button", { name: "New issue" })).toBeInViewport({ ratio: 1 });
		expect(await header.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
		expect((await title.boundingBox())?.width).toBeGreaterThan(100);
	}
});
