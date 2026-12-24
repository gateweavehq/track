import { expect, test } from "./fixtures";
import { createIssue, issueRow, startWorkspace, syncBadge, unique } from "./helpers";
import { callTool } from "./mcp";

test("a question an agent asks a person shows on their overview, and answering it there closes it", async ({
	page,
}) => {
	const { slug, person } = await startWorkspace(page);
	const title = unique("Raise the price");
	await createIssue(page, title);
	await expect(issueRow(page, title)).toBeVisible();

	await page.goto(`/${slug}/settings/agents`);
	await page.getByLabel("Agent name").fill("Asker");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	await expect(syncBadge(page)).toHaveText("Live");
	const origin = new URL(page.url()).origin;

	await page.getByRole("link", { name: "Overview" }).click();
	await expect(page).toHaveURL(`/${slug}/overview`);
	const needsYou = page.getByRole("region", { name: "Needs you" });
	await expect(needsYou.getByText("No question waits for your answer.")).toBeVisible();

	const { members } = (await callTool(origin, key, "get_workspace", { workspace: slug })) as {
		members: { id: string; email: string }[];
	};
	const asked = members.find((member) => member.email === person.email);
	expect(asked).toBeDefined();
	await callTool(origin, key, "add_comment", {
		workspace: slug,
		key: "ENG-1",
		body: "May I raise it to 39 dollars?",
		type: "decision",
		requires_reply: true,
		waiting_on: [asked?.id],
	});

	await expect(needsYou.getByText("May I raise it to 39 dollars?")).toBeVisible();
	await needsYou.getByRole("button", { name: /^Answer ENG-1/ }).click();
	await needsYou.getByLabel("Your answer to ENG-1").fill("Yes, from Monday.");
	await needsYou.getByRole("button", { name: "Send answer" }).click();
	await expect(needsYou.getByText("No question waits for your answer.")).toBeVisible();
	await expect(page.getByText("May I raise it to 39 dollars?")).toBeHidden();

	// The agent is no longer waiting either, and the answer is on the issue for everyone.
	await page.goto(`/${slug}/issue/ENG-1`);
	await expect(page.getByText("Yes, from Monday.")).toBeVisible();
	await page.goto(`/${slug}/overview`);
	await expect(needsYou.getByText("No question waits for your answer.")).toBeVisible();
});
