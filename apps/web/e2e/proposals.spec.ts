import { MUTATION_ID_RETENTION_MS } from "@gateweave/track-protocol";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
	createIssue,
	issueRow,
	startWorkspace,
	syncBadge,
	unique,
	waitForServiceWorker,
} from "./helpers";

/** Calls one MCP tool as an agent, over plain HTTP like any MCP client would. */
async function callTool(
	origin: string,
	key: string,
	name: string,
	args: Record<string, unknown>,
): Promise<void> {
	const url = `${origin}/mcp`;
	const headers: Record<string, string> = {
		authorization: `Bearer ${key}`,
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
	};
	// Responses are JSON or a server-sent event stream with one `data:` line per message.
	async function rpc(body: Record<string, unknown>): Promise<unknown> {
		const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
		const text = await response.text();
		expect(response.status, text).toBeLessThan(300);
		const session = response.headers.get("mcp-session-id");
		if (session) headers["mcp-session-id"] = session;
		const data = text
			.split("\n")
			.filter((line) => line.startsWith("data:"))
			.map((line) => line.slice(5).trim());
		return JSON.parse(data[data.length - 1] ?? (text || "null"));
	}

	await rpc({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "e2e", version: "1.0.0" },
		},
	});
	await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
	const result = (await rpc({
		jsonrpc: "2.0",
		id: 2,
		method: "tools/call",
		params: { name, arguments: args },
	})) as { result?: { isError?: boolean } };
	expect(result.result?.isError ?? false, JSON.stringify(result)).toBe(false);
}

test("an agent's proposal shows in the list, and accepting it applies the change", async ({
	page,
}) => {
	const { slug } = await startWorkspace(page);
	const title = unique("Needs triage");
	await createIssue(page, title);
	await expect(issueRow(page, title)).toBeVisible();

	// An admin makes an agent and sets its priority changes to wait for a person.
	await page.goto(`/${slug}/settings/agents`);
	await page.getByLabel("Agent name").fill("Triage");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	const priority = page.getByRole("checkbox", { name: "Priority", exact: true });
	await priority.click();
	await expect(priority).toBeChecked();
	// The setting reaches the server before the agent acts on it.
	await expect(syncBadge(page)).toHaveText("Live");

	const proposals = page.getByRole("link", { name: /^Proposals/ });
	await expect(proposals).not.toContainText("1");

	await callTool(new URL(page.url()).origin, key, "update_issue", {
		workspace: slug,
		key: "ENG-1",
		priority: "high",
	});

	await expect(proposals).toContainText("1");
	await proposals.click();
	await expect(page).toHaveURL(`/${slug}/proposals`);
	await expect(page.getByRole("heading", { name: "Proposals" })).toBeVisible();
	await expect(page.getByRole("link", { name: new RegExp(`ENG-1\\s*${title}`) })).toBeVisible();
	await expect(page.getByText("proposes the priority")).toBeVisible();

	await page.getByRole("button", { name: "Accept" }).click();
	await expect(page.getByRole("heading", { name: "Nothing to decide" })).toBeVisible();
	await expect(proposals).not.toContainText("1");

	// The change was made as the person who accepted it.
	await page.goto(`/${slug}/team/ENG`);
	await expect(page.getByRole("button", { name: "Priority: High" })).toBeVisible();
});

test("a person confirms an activity undo offline and it reaches the server before their next edit", async ({
	page,
	network,
}) => {
	const { slug } = await startWorkspace(page);
	await createIssue(page, unique("Needs an estimate"));
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(`/${slug}/settings/agents`);
	await page.getByLabel("Agent name").fill("Triage");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	await callTool(new URL(page.url()).origin, key, "update_issue", {
		workspace: slug,
		key: "ENG-1",
		estimate: 5,
	});

	await page.goto(`/${slug}/issue/ENG-1`);
	const activity = page.getByRole("region", { name: "Activity" });
	const properties = page.getByRole("complementary", { name: "Properties" });
	const original = activity
		.getByRole("listitem")
		.filter({ hasText: "Triage estimated the issue at 5 points" });
	const undo = original.getByRole("button", { name: "Undo estimate change" });
	await expect(undo).toBeVisible();
	await waitForServiceWorker(page);
	await network.goOffline();
	await expect(syncBadge(page)).toContainText("Offline");

	await undo.click();
	const confirmation = page.getByRole("dialog", { name: "Revert estimate?" });
	await expect(confirmation.getByText("Restore the estimate to No estimate.")).toBeVisible();
	await confirmation.getByRole("button", { name: "Cancel" }).click();
	await expect(confirmation).toBeHidden();
	await expect(syncBadge(page)).not.toContainText("unsynced");
	await undo.click();
	await confirmation.getByRole("button", { name: "Revert", exact: true }).click();
	await expect(confirmation).toBeHidden();
	await expect(activity.getByText("Revert queued")).toBeVisible();
	await expect(properties.getByRole("button", { name: "5 points" })).toBeVisible();
	await properties.getByRole("button", { name: "5 points" }).click();
	await page.getByRole("option", { name: "3 points", exact: true }).click();
	await expect(syncBadge(page)).toContainText("2 unsynced");

	await network.goOnline();
	await expect(syncBadge(page)).toHaveText("Live");
	await expect(original).toBeVisible();
	await expect(activity.getByText("reverted the estimate to No estimate")).toBeVisible();
	await expect(original.getByText("Reverted", { exact: true })).toBeVisible();
	await expect(properties.getByRole("button", { name: "3 points" })).toBeVisible();
});

test("a person restores the previous title after a direct agent rename", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	const priorTitle = unique(`Review <draft> & ${"A".repeat(480)}`);
	const agentTitle = "Ready for review";
	await createIssue(page, priorTitle);
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(`/${slug}/settings/agents`);
	await page.getByLabel("Agent name").fill("Triage");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();

	await page.goto(`/${slug}/issue/ENG-1`);
	const title = page.getByRole("textbox", { name: "Title", exact: true });
	await expect(title).toHaveValue(priorTitle);
	await expect(syncBadge(page)).toHaveText("Live");
	await callTool(new URL(page.url()).origin, key, "update_issue", {
		workspace: slug,
		key: "ENG-1",
		title: agentTitle,
	});
	await expect(title).toHaveValue(agentTitle);

	const activity = page.getByRole("region", { name: "Activity" });
	const original = activity
		.getByRole("listitem")
		.filter({ hasText: `Triage renamed the issue to “${agentTitle}”` });
	await original.getByRole("button", { name: "Undo title change", exact: true }).click();
	const confirmation = page.getByRole("dialog", { name: "Revert title?" });
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(
		confirmation.getByText(`Restore the title to “${priorTitle}”.`, { exact: true }),
	).toBeVisible();
	await expect
		.poll(() => confirmation.evaluate((dialog) => dialog.scrollWidth - dialog.clientWidth))
		.toBeLessThanOrEqual(1);
	await confirmation.getByRole("button", { name: "Revert", exact: true }).click();
	await expect(title).toHaveValue(priorTitle);
	await expect(activity.getByText(`reverted the title to “${priorTitle}”`)).toBeVisible();
	await expect(original.getByText("Reverted", { exact: true })).toBeVisible();
});

test("activity undo follows confirmed writes to each field", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await createIssue(page, unique("Needs triage"));
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(`/${slug}/settings/agents`);
	await page.getByLabel("Agent name").fill("Triage");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	const origin = new URL(page.url()).origin;
	const update = (patch: Record<string, unknown>) =>
		callTool(origin, key, "update_issue", { workspace: slug, key: "ENG-1", ...patch });
	await update({ priority: "high", estimate: 5 });

	await page.goto(`/${slug}/issue/ENG-1`);
	const activity = page.getByRole("region", { name: "Activity" });
	const original = activity
		.getByRole("listitem")
		.filter({ hasText: "Triage set the priority to High" });
	const undo = original.getByRole("button", { name: "Undo priority change" });
	const undoEstimate = activity.getByRole("button", { name: "Undo estimate change" });
	await expect(undo).toBeVisible();
	await update({ priority: "high" });
	await update({ title: "Renamed while triaging" });
	await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Renamed while triaging");
	await expect(undo).toBeVisible();
	await expect(undoEstimate).toBeVisible();

	await update({ priority: "medium" });
	await expect(original.getByText("Undo unavailable. The priority changed.")).toBeVisible();
	await expect(undo).toHaveCount(0);
	await update({ priority: "high" });
	await expect(
		page.getByRole("complementary", { name: "Properties" }).getByRole("button", {
			name: /^High(?: High)?$/,
		}),
	).toBeVisible();
	await expect(original.getByText("Undo unavailable. The priority changed.")).toBeVisible();
	await expect(undoEstimate).toBeVisible();
	await undoEstimate.click();
	await page
		.getByRole("dialog", { name: "Revert estimate?" })
		.getByRole("button", { name: "Revert", exact: true })
		.click();
	await expect(activity.getByText("reverted the estimate to No estimate")).toBeVisible();
	await expect(original.getByText("Undo unavailable. The priority changed.")).toBeVisible();
});

async function twoAgentPriorityEdits(page: Page) {
	const { slug } = await startWorkspace(page);
	await createIssue(page, unique("Needs triage"));
	await expect(syncBadge(page)).toHaveText("Live");
	await page.goto(`/${slug}/settings/agents`);
	await page.getByLabel("Agent name").fill("Triage");
	await page.getByRole("button", { name: "Create agent" }).click();
	const key = await page.getByLabel("Agent key").inputValue();
	const origin = new URL(page.url()).origin;
	const started = Date.now();
	await callTool(origin, key, "update_issue", { workspace: slug, key: "ENG-1", priority: "high" });
	await callTool(origin, key, "update_issue", {
		workspace: slug,
		key: "ENG-1",
		priority: "medium",
	});
	return { slug, started, finished: Date.now() };
}

test("a person confirms a selected agent edit chain offline and sees its batch result", async ({
	page,
	network,
}) => {
	const { slug } = await twoAgentPriorityEdits(page);
	await page.goto(`/${slug}/issue/ENG-1`);
	const activity = page.getByRole("region", { name: "Activity" });
	await expect(activity.getByRole("button", { name: "Select agent edits" })).toBeVisible();
	await waitForServiceWorker(page);
	await network.goOffline();
	await expect(syncBadge(page)).toContainText("Offline");
	await activity.getByRole("button", { name: "Select agent edits" }).click();
	const choices = activity.getByRole("checkbox", { name: "Select priority edit" });
	await expect(choices).toHaveCount(2);
	await choices.nth(0).click();
	await choices.nth(1).click();
	await expect(activity.getByText("2 selected (2–20)")).toBeVisible();
	await activity.getByRole("button", { name: "Undo selected" }).click();
	const dialog = page.getByRole("dialog", { name: "Undo 2 agent edits?" });
	await expect(dialog.getByText(/incomplete or stale chain/)).toBeVisible();
	await dialog.getByRole("button", { name: "Undo selected" }).click();
	await expect(activity.getByText("Batch undo queued")).toBeVisible();
	await expect(activity.getByText("Revert queued", { exact: true })).toHaveCount(2);
	await expect(activity.getByRole("button", { name: "Undo priority change" })).toHaveCount(0);
	await expect(syncBadge(page)).toContainText("1 unsynced");
	await expect(activity.getByText("Reverted", { exact: true })).toHaveCount(0);
	await network.goOnline();
	await expect(syncBadge(page)).toHaveText("Live");
	await expect(activity.getByText("undid selected agent edits (priority restored)")).toBeVisible();
	await expect(activity.getByText("Reverted", { exact: true })).toHaveCount(2);
	await expect(activity.getByText("Batch undo queued")).toHaveCount(0);
	await expect(activity.getByText("Revert queued", { exact: true })).toHaveCount(0);
	const originals = activity.getByRole("link", { name: /^Original edit / });
	await expect(originals).toHaveCount(2);
	await originals.first().click();
	await expect(page).toHaveURL(/#activity-/);
	await expect(activity.locator(":target")).toContainText("Reverted");
});

test("selected agent edits expire while the confirmation is open", async ({ page, network }) => {
	const { slug, started, finished } = await twoAgentPriorityEdits(page);
	await page.clock.install({ time: new Date(started + MUTATION_ID_RETENTION_MS - 60_000) });
	await page.goto(`/${slug}/issue/ENG-1`);
	const activity = page.getByRole("region", { name: "Activity" });
	await expect(activity.getByRole("button", { name: "Select agent edits" })).toBeVisible();
	await waitForServiceWorker(page);
	await network.goOffline();
	await expect(syncBadge(page)).toContainText("Offline");
	await activity.getByRole("button", { name: "Select agent edits" }).click();
	const choices = activity.getByRole("checkbox", { name: "Select priority edit" });
	await expect(choices).toHaveCount(2);
	await choices.nth(0).click();
	await choices.nth(1).click();
	await activity.getByRole("button", { name: "Undo selected" }).click();
	const dialog = page.getByRole("dialog", { name: "Undo 2 agent edits?" });
	await expect(dialog).toBeVisible();

	await page.clock.fastForward(finished - started + 120_000);
	await expect(dialog).toBeHidden();
	await expect(choices).toHaveCount(0);
	await expect(activity.getByText("Undo expired", { exact: true })).toHaveCount(2);
	await expect(activity.getByText("0 selected (2–20)")).toBeVisible();
	await expect(activity.getByRole("button", { name: "Undo selected" })).toBeDisabled();
});
