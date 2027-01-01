import turnstileTestKeys from "../src/lib/turnstile-test-keys.json" with { type: "json" };
import { expect, newBrowserContext, test } from "./fixtures";
import {
	createIssue,
	issueRow,
	joinByInvitation,
	startWorkspace,
	syncBadge,
	unique,
} from "./helpers";

test("a request waits in the team's intake, out of lists, until it is accepted or declined", async ({
	page,
}) => {
	const { slug } = await startWorkspace(page);
	const planned = unique("Write the onboarding guide");
	const wanted = unique("Export the board to PDF");
	const unwanted = unique("Rewrite it in another language");
	await createIssue(page, planned);

	// Requests are filed from the team's intake page, and the list leaves them out.
	await page.goto(`/${slug}/team/ENG`);
	await page.getByRole("link", { name: "Engineering intake, 0 requests" }).click();
	await expect(page.getByRole("heading", { name: "No requests waiting" })).toBeVisible();
	for (const title of [wanted, unwanted]) {
		await page.getByRole("button", { name: "New request" }).first().click();
		await page.getByLabel("Title").fill(title);
		await page.getByRole("button", { name: "File request" }).click();
		await expect(page.getByRole("dialog")).toBeHidden();
	}
	const intake = page.getByRole("list", { name: "Engineering intake" });
	await expect(intake.getByRole("listitem")).toHaveCount(2);
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(`/${slug}/team/ENG`);
	await expect(issueRow(page, planned)).toBeVisible();
	await expect(issueRow(page, wanted)).toBeHidden();

	// Accepted from its page, a request joins the list.
	await page.goto(`/${slug}/issue/ENG-2`);
	const notice = page.getByRole("status").filter({ hasText: /^A request in/ });
	await expect(notice).toBeVisible();
	await notice.getByRole("button", { name: "Accept" }).click();
	await expect(notice).toBeHidden();
	await expect(page.getByText("accepted the request")).toBeVisible();

	// Declined from the intake page, with a reply, it is canceled.
	await page.goto(`/${slug}/team/ENG/intake`);
	await intake.getByRole("button", { name: "Decline ENG-3" }).click();
	await page.getByLabel("Reply").fill("Not something we plan to do.");
	await page.getByRole("dialog").getByRole("button", { name: "Decline" }).click();
	await expect(page.getByRole("heading", { name: "No requests waiting" })).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");

	await page.goto(`/${slug}/team/ENG`);
	await expect(issueRow(page, wanted)).toBeVisible();
	await page.goto(`/${slug}/issue/ENG-3`);
	await expect(page.getByText("declined the request")).toBeVisible();
	await expect(page.getByText("Not something we plan to do.")).toBeVisible();
	const properties = page.getByRole("complementary", { name: "Properties" });
	await expect(properties.getByRole("button", { name: /^Canceled/ })).toBeVisible();
});

test("whoever follows a team's intake hears of each new request", async ({ page, browser }) => {
	const workspace = await startWorkspace(page);
	const { slug } = workspace;
	const title = unique("Refund for a double charge");
	const quiet = unique("Filed while nobody follows");
	const context = await newBrowserContext(browser);
	try {
		const guest = await context.newPage();
		await joinByInvitation(page, guest, workspace);

		await page.goto(`/${slug}/team/ENG/intake`);
		await page.getByRole("button", { name: "Follow Engineering's intake" }).click();
		const stop = page.getByRole("button", { name: "Stop following Engineering's intake" });
		await expect(stop).toHaveAttribute("aria-pressed", "true");
		await expect(syncBadge(page)).toHaveText("Live");

		const file = async (name: string) => {
			await guest.goto(`/${slug}/team/ENG/intake`);
			await guest.getByRole("button", { name: "New request" }).first().click();
			await guest.getByLabel("Title").fill(name);
			await guest.getByRole("button", { name: "File request" }).click();
			await expect(guest.getByRole("dialog")).toBeHidden();
			await expect(syncBadge(guest)).toHaveText("Live");
		};
		await file(title);

		// It reaches the owner's inbox live, saying what it is, and the page knows they follow.
		await page.goto(`/${slug}/inbox`);
		const row = page.getByRole("listitem").filter({ hasText: title });
		await expect(row).toContainText("filed a request");

		// Stopping is kept across a reload, and the next one tells nobody.
		await page.goto(`/${slug}/team/ENG/intake`);
		await stop.click();
		await expect(page.getByRole("button", { name: "Follow Engineering's intake" })).toBeVisible();
		await expect(syncBadge(page)).toHaveText("Live");
		await page.reload();
		await expect(page.getByRole("button", { name: "Follow Engineering's intake" })).toBeVisible();

		await file(quiet);
		await page.goto(`/${slug}/inbox`);
		await expect(row).toBeVisible();
		await expect(page.getByRole("listitem").filter({ hasText: quiet })).toHaveCount(0);

		// The settings have a line for it.
		await page.goto(`/${slug}/settings/notifications`);
		await expect(page.getByText("New requests", { exact: true })).toBeVisible();
	} finally {
		await context.close();
	}
});

test("an admin who turns the form on follows the intake from then on", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/team/ENG/intake`);
	await expect(page.getByRole("button", { name: "Follow Engineering's intake" })).toBeVisible();

	await page.getByRole("button", { name: "Form and email" }).click();
	const dialog = page.getByRole("dialog", { name: "Intake for Engineering" });
	await dialog
		.getByRole("region", { name: "Request form" })
		.getByRole("button", { name: "Turn on" })
		.click();
	await dialog.getByRole("button", { name: "Close" }).first().click();
	await expect(
		page.getByRole("button", { name: "Stop following Engineering's intake" }),
	).toHaveAttribute("aria-pressed", "true");
});

test("an admin turns the team's request form on, shares its link, and turns it off", async ({
	page,
}) => {
	const { slug } = await startWorkspace(page);
	await page.goto(`/${slug}/team/ENG/intake`);
	await page.getByRole("button", { name: "Form and email" }).click();
	const dialog = page.getByRole("dialog", { name: "Intake for Engineering" });
	const form = dialog.getByRole("region", { name: "Request form" });
	const email = dialog.getByRole("region", { name: "Email address" });
	await expect(form.getByText("The form is off.")).toBeVisible();
	// The test server has no email domain, and the dialog says so. Its Turnstile pair is
	// Cloudflare's published always-pass test pair.
	await expect(email.getByRole("alert")).toContainText("INTAKE_EMAIL_DOMAIN");

	await form.getByRole("button", { name: "Turn on" }).click();
	const link = form.getByLabel("Form link");
	await expect(link).toHaveValue(/\/request\/[\w-]+\/[0-9a-f]{32}$/);
	const first = await link.inputValue();
	await form.getByRole("button", { name: "New link" }).click();
	await page
		.getByRole("dialog", { name: "Replace the form link?" })
		.getByRole("button", { name: "New link" })
		.click();
	await expect(link).not.toHaveValue(first);
	await expect(syncBadge(page)).toHaveText("Live");

	// The always-pass test pair opens the form; production would refuse the same key.
	const response = await page.request.get(await link.inputValue());
	expect(response.status()).toBe(200);
	expect(await response.text()).toContain(`data-sitekey="${turnstileTestKeys.alwaysPass.siteKey}"`);

	await form.getByRole("button", { name: "Turn off" }).click();
	await page
		.getByRole("dialog", { name: "Turn off the form link?" })
		.getByRole("button", { name: "Turn off" })
		.click();
	await expect(form.getByText("The form is off.")).toBeVisible();

	// The address turns on too, though this server does not say where it is.
	await email.getByRole("button", { name: "Turn on" }).click();
	await expect(email.getByText("It is on, but this server does not say where.")).toBeVisible();
	await email.getByRole("button", { name: "Turn off" }).click();
	await page
		.getByRole("dialog", { name: "Turn off the intake address?" })
		.getByRole("button", { name: "Turn off" })
		.click();
	await expect(email.getByText("The address is off.")).toBeVisible();
});

test("a visitor files a request through the public form's real always-pass widget", async ({
	page: visitor,
	browser,
	baseURL,
}) => {
	// The default context keeps the fixture's CSP checks on the public page.
	const ownerContext = await newBrowserContext(browser, { baseURL });
	try {
		const owner = await ownerContext.newPage();
		const { slug } = await startWorkspace(owner);
		await owner.goto(`/${slug}/team/ENG/intake`);
		await owner.getByRole("button", { name: "Form and email" }).click();
		const dialog = owner.getByRole("dialog", { name: "Intake for Engineering" });
		const form = dialog.getByRole("region", { name: "Request form" });
		await form.getByRole("button", { name: "Turn on" }).click();
		const input = form.getByLabel("Form link");
		await expect(input).toHaveValue(/\/request\/[\w-]+\/[0-9a-f]{32}$/);
		const link = await input.inputValue();
		await expect
			.poll(async () => (await owner.request.get(link)).status(), { timeout: 5_000 })
			.toBe(200);

		expect(await visitor.context().cookies()).toEqual([]);
		await visitor.goto(link);
		await expect(visitor.getByRole("heading", { name: "Request for Engineering" })).toBeVisible();
		const token = visitor.locator('input[name="cf-turnstile-response"]');
		await expect(token).toHaveValue(/.+/, { timeout: 15_000 });

		await visitor.getByLabel("Title").fill(unique("Sent through the public form"));
		await visitor.getByLabel(/Description/).fill("Filed by the browser test.");
		await visitor.getByRole("button", { name: "Send request" }).click();
		await expect(visitor.getByRole("heading", { name: "Request sent" })).toBeVisible();

		await owner.goto(`/${slug}/team/ENG`);
		await expect(owner.getByRole("link", { name: "Engineering intake, 1 request" })).toBeVisible();
	} finally {
		await ownerContext.close();
	}
});
