import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, newBrowserContext, test } from "./fixtures";
import { createWorkspace, signUp, startWorkspace, waitForHydration } from "./helpers";

// Invitations sent to someone who never opens the link: they are listed after sign-in, and a person
// who goes straight to a workspace sees the count in its menu.

function openStateDb() {
	// The same folder server.mjs migrates and serves, wherever TRACK_E2E_STATE_DIR put it.
	const state = process.env.TRACK_E2E_STATE_DIR
		? resolve(process.env.TRACK_E2E_STATE_DIR)
		: resolve(import.meta.dirname, "../.wrangler/e2e-state");
	const directory = resolve(state, "v3/d1/miniflare-D1DatabaseObject");
	const file = readdirSync(directory).find((name) => name.endsWith(".sqlite"));
	if (!file) throw new Error("No local D1 database found");
	return new DatabaseSync(join(directory, file));
}

test("a member invited to another workspace sees it in the workspace menu and joins from home", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		const guest = await signUp(guestPage);
		const own = await createWorkspace(guestPage);
		// Email is off in the test setup, so no one can verify an address, and Better Auth lists
		// invitations only to a verified one. Mark this person verified, as a mailer would.
		const db = openStateDb();
		try {
			db.prepare("UPDATE user SET email_verified = 1 WHERE email = ?").run(guest.email);
		} finally {
			db.close();
		}

		// Invited by address, the link never shared.
		await page.goto(`/${workspace.slug}/settings/members`);
		await page.getByLabel("Email address").fill(guest.email);
		await page.getByRole("button", { name: "Create invite link" }).click();
		await expect(page.getByLabel("Invite link")).toHaveValue(/\/invite#/);

		// Straight to their own workspace: the menu says an invitation waits, and where.
		await guestPage.goto(`/${own.slug}`);
		await waitForHydration(guestPage);
		const menu = guestPage.getByRole("button", { name: new RegExp(own.name) });
		await expect(menu).toContainText("1 workspace invitation waiting");
		await menu.click();
		const switchItem = guestPage.getByRole("menuitem", { name: /Switch workspace/ });
		await expect(switchItem).toContainText("1");
		await switchItem.click();

		// Home lists it, and accepting opens the workspace.
		await expect(guestPage.getByRole("heading", { name: "Workspace invitations" })).toBeVisible();
		await expect(guestPage.getByText(workspace.name)).toBeVisible();
		await guestPage.getByRole("button", { name: "Accept" }).click();
		await expect(guestPage).toHaveURL(new RegExp(`/${workspace.slug}(/team/ENG)?$`));

		// Answered, it is counted no more.
		await guestPage.goto(`/${own.slug}`);
		await waitForHydration(guestPage);
		await expect(guestPage.getByRole("button", { name: new RegExp(own.name) })).not.toContainText(
			"invitation waiting",
		);
	} finally {
		await guestContext.close();
	}
});
