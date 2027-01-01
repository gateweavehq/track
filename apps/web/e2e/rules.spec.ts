import { expect, newBrowserContext, test } from "./fixtures";
import {
	createIssue,
	issueRow,
	joinByInvitation,
	startWorkspace,
	syncBadge,
	unique,
} from "./helpers";

test("asks for explicit status choices before creating a rule", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/settings/rules`);
	await page.getByRole("button", { name: "Create rule", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Create a rule" });
	const submit = dialog.getByRole("button", { name: "Create rule", exact: true });
	await dialog.getByLabel("Name").fill("Move matching issues");
	await dialog.getByRole("button", { name: "Add condition" }).click();
	await dialog.getByRole("button", { name: "Add action" }).click();

	await submit.click();
	await expect(dialog.getByRole("alert")).toHaveText("Choose a status for the condition.");
	await dialog.getByRole("combobox", { name: "Condition status" }).selectOption("backlog");
	await submit.click();
	await expect(dialog.getByRole("alert")).toHaveText("Choose the status to set.");
	await dialog.getByRole("combobox", { name: "New status" }).selectOption("done");
	await submit.click();

	await expect(dialog).toBeHidden();
	await expect(page.getByText("Move matching issues", { exact: true })).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");
});

test("workspace recipes triage issues and prioritize labelled bugs", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	const title = unique("Test the exporter");
	await page.goto(`/${slug}/settings/labels`);
	await page.getByRole("button", { name: "Create label" }).click();
	const labelDialog = page.getByRole("dialog", { name: "Create label" });
	await labelDialog.getByLabel("Name").fill("Bug");
	await labelDialog.getByRole("button", { name: "Create label" }).click();
	await expect(labelDialog).toBeHidden();
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(`/${slug}/settings/rules`);
	await page.getByRole("button", { name: "Triage new issues" }).click();
	const dialog = page.getByRole("dialog", { name: "Create a rule" });
	const submit = dialog.getByRole("button", { name: "Create rule", exact: true });
	await expect(dialog.getByLabel("Name")).toHaveValue("Triage new issues");
	await dialog.getByRole("combobox", { name: "Team", exact: true }).selectOption({ index: 1 });
	await submit.click();
	await expect(dialog.getByRole("alert")).toHaveText(
		"Choose a member or Unassign for the assignment.",
	);
	const member = dialog.getByRole("combobox", { name: "Member" });
	await member.selectOption({ index: 2 });
	const memberName = await member.locator("option:checked").textContent();
	await dialog.getByRole("combobox", { name: "Label" }).selectOption({ label: "Bug" });
	await dialog.getByRole("combobox", { name: "Action to add" }).selectOption("comment");
	await dialog.getByRole("button", { name: "Add action" }).click();
	await dialog.getByRole("textbox", { name: "Comment text" }).fill("Thanks for filing {{key}}.");
	await submit.click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText(/When an issue is created, if team is ENG:/)).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(`/${slug}/team/ENG`);
	await createIssue(page, title);
	await issueRow(page, title).click();
	const comment = page.getByRole("article", { name: "Comment by Rule Triage new issues" });
	await expect(comment).toContainText("ENG-1");
	const properties = page.getByRole("complementary", { name: "Properties" });
	await expect(properties.getByText("Bug", { exact: true })).toBeVisible();
	await expect(properties.getByText(memberName ?? "", { exact: true })).toBeVisible();

	// The log says the rule fired, and links the issue.
	await page.goto(`/${slug}/settings/rules`);
	await page.getByRole("button", { name: "Log" }).click();
	const log = page.getByRole("dialog", { name: /Triage new issues — log/ });
	await expect(log.getByText("did its actions")).toBeVisible();
	await expect(log.getByRole("link", { name: "ENG-1" })).toBeVisible();
	await page.keyboard.press("Escape");

	await page.getByRole("button", { name: "Pause", exact: true }).click();
	await expect(page.getByText("paused")).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");
	await page.getByRole("button", { name: "Prioritize labelled bugs" }).click();
	await expect(dialog.getByLabel("Name")).toHaveValue("Prioritize labelled bugs");
	await dialog.getByRole("combobox", { name: "Label" }).selectOption({ label: "Bug" });
	await submit.click();
	await expect(dialog).toBeHidden();
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(`/${slug}/team/ENG`);
	await createIssue(page, unique("Unanswered"));
	await expect(syncBadge(page)).toHaveText("Live");
	await page.goto(`/${slug}/issue/ENG-2`);
	await expect(properties.getByRole("button", { name: /^No priority/ })).toBeVisible();
	await expect(
		page.getByRole("article", { name: "Comment by Rule Triage new issues" }),
	).toHaveCount(0);
	await expect(properties.getByText("Bug", { exact: true })).toHaveCount(0);
	await properties.getByRole("button", { name: "Add labels" }).click();
	await page.getByRole("option", { name: "Bug", exact: true }).click();
	await page.keyboard.press("Escape");
	await expect(properties.getByRole("button", { name: /^Urgent/ })).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");
});

test("a deleted label must be replaced before a rule is saved", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	const createLabel = async (name: string) => {
		await page.goto(`/${slug}/settings/labels`);
		await page.getByRole("button", { name: "Create label" }).click();
		const dialog = page.getByRole("dialog", { name: "Create label" });
		await dialog.getByLabel("Name").fill(name);
		await dialog.getByRole("button", { name: "Create label" }).click();
		await expect(dialog).toBeHidden();
		await expect(syncBadge(page)).toHaveText("Live");
	};
	await createLabel("Old");
	await createLabel("New");

	const rules = `/${slug}/settings/rules`;
	await page.goto(rules);
	await page.getByRole("button", { name: "Create rule", exact: true }).click();
	const create = page.getByRole("dialog", { name: "Create a rule" });
	await create.getByLabel("Name").fill("Label new issues");
	await create.getByRole("combobox", { name: "Action to add" }).selectOption("addLabel");
	await create.getByRole("button", { name: "Add action" }).click();
	await create.getByRole("combobox", { name: "Label" }).selectOption({ label: "Old" });
	await create.getByRole("button", { name: "Create rule" }).click();
	await expect(create).toBeHidden();
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(`/${slug}/settings/labels`);
	await page.locator("li", { hasText: "Old" }).getByRole("button", { name: "Delete" }).click();
	await page
		.getByRole("dialog", { name: "Delete Old?" })
		.getByRole("button", { name: "Delete label" })
		.click();
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(rules);
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	const edit = page.getByRole("dialog", { name: "Edit Label new issues" });
	const label = edit.getByRole("combobox", { name: "Label" });
	await expect(label).toHaveValue("");
	await edit.getByRole("button", { name: "Save", exact: true }).click();
	await expect(edit.getByRole("alert")).toHaveText(
		"A label action still asks you to pick a label.",
	);
	await expect(edit).toBeVisible();
	await label.selectOption({ label: "New" });
	await edit.getByRole("button", { name: "Save", exact: true }).click();
	await expect(edit).toBeHidden();
	await expect(syncBadge(page)).toHaveText("Live");
});

test("a completed cycle requires an explicit replacement in a rule", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	const teams = `/${slug}/settings/teams`;
	const rules = `/${slug}/settings/rules`;
	const cycleSettings = page.getByRole("dialog", { name: "Cycles for Engineering" });
	const openCycleSettings = async () => {
		await page.goto(teams);
		await page.getByRole("button", { name: "Cycles for Engineering" }).click();
	};
	await openCycleSettings();
	await cycleSettings.getByLabel("Work in cycles").click();
	const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
	await cycleSettings.getByLabel("Next cycle starts").fill(today);
	await cycleSettings.getByRole("button", { name: "Save", exact: true }).click();
	await expect(cycleSettings).toBeHidden();
	await expect(page.getByRole("link", { name: "Engineering cycles" })).toBeVisible();

	await page.goto(rules);
	await page.getByRole("button", { name: "Create rule", exact: true }).click();
	const create = page.getByRole("dialog", { name: "Create a rule" });
	await create.getByLabel("Name").fill("Plan new work");
	await create.getByRole("combobox", { name: "Action to add" }).selectOption("moveToCycle");
	await create.getByRole("button", { name: "Add action" }).click();
	await create.getByRole("combobox", { name: "Cycle" }).selectOption({ label: "Cycle 1" });
	await create.getByRole("button", { name: "Create rule", exact: true }).click();
	await expect(create).toBeHidden();
	await expect(syncBadge(page)).toHaveText("Live");

	await openCycleSettings();
	await cycleSettings.getByLabel("Work in cycles").click();
	await cycleSettings.getByRole("button", { name: "Turn off cycles" }).click();
	await expect(cycleSettings).toBeHidden();
	await expect(page.getByRole("link", { name: "Engineering cycles" })).toBeHidden();

	await page.goto(rules);
	// The page opens with what this browser has stored; the edit must see the cycle as ended.
	await expect(syncBadge(page)).toHaveText("Live");
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	const edit = page.getByRole("dialog", { name: "Edit Plan new work" });
	const cycle = edit.getByRole("combobox", { name: "Cycle" });
	const save = edit.getByRole("button", { name: "Save", exact: true });
	await save.click();
	await expect(edit.getByRole("alert")).toHaveText(
		"Choose a cycle or take the issue out of its cycle.",
	);
	await expect(cycle.locator("option:checked")).toHaveText("Pick a cycle");
	await cycle.selectOption({ label: "Out of its cycle" });
	await save.click();
	await expect(edit).toBeHidden();
	await expect(syncBadge(page)).toHaveText("Live");
	await page.reload();
	await expect(page.getByText("When an issue is created: take it out of its cycle.")).toBeVisible();
});

test("a removed assignee can be replaced with Unassign", async ({ page, browser }) => {
	const workspace = await startWorkspace(page);
	const guestContext = await newBrowserContext(browser);
	try {
		const guest = await joinByInvitation(page, await guestContext.newPage(), workspace);
		const rules = `/${workspace.slug}/settings/rules`;
		await page.goto(rules);
		await page.getByRole("button", { name: "Create rule", exact: true }).click();
		const create = page.getByRole("dialog", { name: "Create a rule" });
		await create.getByLabel("Name").fill("Route new issues");
		await create.getByRole("combobox", { name: "Action to add" }).selectOption("assign");
		await create.getByRole("button", { name: "Add action" }).click();
		await create.getByRole("combobox", { name: "Member" }).selectOption({ label: guest.name });
		await create.getByRole("button", { name: "Create rule" }).click();
		await expect(create).toBeHidden();
		await expect(syncBadge(page)).toHaveText("Live");

		await page.goto(`/${workspace.slug}/settings/members`);
		const menu = page.getByRole("button", { name: `More for ${guest.name}` });
		await menu.click();
		await page.getByRole("menuitem", { name: "Remove from workspace" }).click();
		await page
			.getByRole("dialog", { name: `Remove ${guest.name}?` })
			.getByRole("button", { name: "Remove", exact: true })
			.click();
		await expect(menu).toHaveCount(0);

		await page.goto(rules);
		const editButton = page.getByRole("button", { name: "Edit", exact: true });
		await editButton.click();
		const edit = page.getByRole("dialog", { name: "Edit Route new issues" });
		const assignee = edit.getByRole("combobox", { name: "Member" });
		await expect(assignee).toHaveValue("");
		await assignee.selectOption({ label: "Unassign" });
		await edit.getByRole("button", { name: "Save", exact: true }).click();
		await expect(edit).toBeHidden();
		await expect(syncBadge(page)).toHaveText("Live");
		await page.reload();
		await editButton.click();
		await expect(assignee.locator("option:checked")).toHaveText("Unassign");
	} finally {
		await guestContext.close();
	}
});
