import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";
import { createIssue, issueRow, startWorkspace, unique, waitForHydration } from "./helpers";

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

test("sign-in announces invalid fields and focuses a failed request without submitting twice", async ({
	page,
}) => {
	const responseGate = Promise.withResolvers<void>();
	let requests = 0;
	await page.route("**/api/auth/sign-in/email", async (route) => {
		requests++;
		await responseGate.promise;
		await route.fulfill({
			status: 401,
			json: { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" },
		});
	});

	await page.goto("/login");
	await waitForHydration(page);
	const form = page.locator("main form");
	const email = page.getByLabel("Email");
	const password = page.getByLabel("Password");
	const submit = page.getByRole("button", { name: "Sign in", exact: true });
	await expect(form).toHaveAttribute("method", "post");

	await email.fill("not-an-email");
	await submit.click();
	await expect(email).toHaveAttribute("aria-invalid", "true");
	await expect(password).toHaveAttribute("aria-invalid", "true");
	await expect(email).toBeFocused();
	await email.fill("track-test@example.test");
	await password.fill("fake-password-123");
	await expect(email).not.toHaveAttribute("aria-invalid", "true");
	await expect(password).not.toHaveAttribute("aria-invalid", "true");
	await email.fill("not-an-email-again");
	await expect(email).toHaveAttribute("aria-invalid", "true");
	await email.fill("track-test@example.test");
	await expect(email).not.toHaveAttribute("aria-invalid", "true");

	try {
		await submit.click();
		await expect.poll(() => requests).toBe(1);
		await expect(form).toHaveAttribute("aria-busy", "true");
		await expect(page.getByRole("button", { name: "Signing in…" })).toBeDisabled();
		await form.evaluate((element: HTMLFormElement) => element.requestSubmit());
	} finally {
		responseGate.resolve();
	}

	const alert = page.getByRole("alert");
	await expect(alert).toHaveText("Invalid email or password");
	await expect(alert).toBeFocused();
	await expect(form).toHaveAttribute("aria-busy", "false");
	await expect(submit).toBeEnabled();
	expect(requests).toBe(1);
});
