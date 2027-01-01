import { expect, newBrowserContext, test } from "./fixtures";
import {
	createIssue,
	issueRow,
	joinByInvitation,
	startWorkspace,
	syncBadge,
	unique,
	waitForHydration,
} from "./helpers";

// Changing a name and a password on the account page. What the server refuses, and why, is in
// test/account-changes.test.ts; these show what people see of it, on each browser involved.

test("someone changes their name, and the team sees it as it happens", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	const { slug } = workspace;
	await createIssue(page, unique("Rotate the signing keys"));

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		const guest = await joinByInvitation(page, guestPage, workspace);

		await page.goto(`/${slug}/issue/ENG-1`);
		const box = page.getByRole("textbox", { name: "Comment", exact: true });
		await box.click();
		await box.pressSequentially("Over to you, @guest");
		await box.press("Enter");
		await page.getByRole("button", { name: "Comment", exact: true }).click();
		const posted = page.getByRole("article").filter({ hasText: "Over to you" });
		await expect(posted.getByText(`@${guest.name}`, { exact: true })).toBeVisible();

		await guestPage.goto(`/${slug}`);
		await guestPage.getByRole("button", { name: workspace.name }).first().click();
		await guestPage.getByRole("menuitem", { name: "Your account" }).click();
		await expect(guestPage.getByRole("heading", { name: "Your account" })).toBeVisible();

		const save = guestPage.getByRole("button", { name: "Save name" });
		const field = guestPage.getByLabel("Your name");
		await expect(field).toHaveValue(guest.name);
		await expect(save).toBeDisabled();

		const name = unique("Renamed");
		await field.fill(`  ${name}  `);
		await save.click();
		await expect(guestPage.getByText("Your name is changed.")).toBeVisible();
		await expect(field).toHaveValue(name);
		await expect(guestPage.locator("header").getByText(name)).toBeVisible();
		await expect(save).toBeDisabled();

		// The owner, who never reloaded, sees it as it happens, in what was already written too.
		await expect(posted.getByText(`@${name}`, { exact: true })).toBeVisible();
		await expect(page.getByText(guest.name)).toHaveCount(0);

		await guestPage.reload();
		await expect(guestPage.getByLabel("Your name")).toHaveValue(name);
	} finally {
		await guestContext.close();
	}
});

test("someone changes their password, and only this browser stays signed in", async ({
	page,
	context,
	browser,
}) => {
	const { person, slug } = await startWorkspace(page);
	const before = unique("Before the password changed");
	await createIssue(page, before);
	// Reloaded, so nothing from making the workspace is still moving when the session ends.
	await page.reload();
	await expect(issueRow(page, before)).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");

	const elsewhereContext = await newBrowserContext(browser);
	try {
		const elsewhere = await elsewhereContext.newPage();
		const signIn = async (password: string) => {
			await elsewhere.goto("/login");
			await waitForHydration(elsewhere);
			await elsewhere.getByLabel("Email").fill(person.email);
			await elsewhere.getByLabel("Password").fill(password);
			await elsewhere.getByRole("button", { name: "Sign in", exact: true }).click();
		};
		await signIn(person.password);
		await expect(elsewhere).not.toHaveURL(/\/login/);
		await elsewhere.goto(`/${slug}/team/ENG`);
		await expect(issueRow(elsewhere, before)).toBeVisible();
		await expect(syncBadge(elsewhere)).toHaveText("Live");

		const account = await context.newPage();
		await account.goto("/settings/account");
		await account.getByRole("button", { name: "Change password" }).click();
		const newPassword = "a-new-correct-horse";
		const fill = async (current: string, again: string) => {
			await account.getByLabel("Current password").fill(current);
			await account.getByLabel("New password", { exact: true }).fill(newPassword);
			await account.getByLabel("New password again").fill(again);
			await account.getByRole("button", { name: "Save password" }).click();
		};

		// Neither of these changes anything.
		await fill(person.password, "something-else-again");
		await expect(account.getByRole("alert")).toHaveText("The new passwords do not match.");
		await fill("not-the-password", newPassword);
		await expect(account.getByRole("alert")).toHaveText("That password is not right.");
		await expect(syncBadge(elsewhere)).toHaveText("Live");

		await fill(person.password, newPassword);
		await expect(
			account.getByText("Your password is changed, and your other devices are signed out."),
		).toBeVisible();
		await expect(account.getByLabel("Current password")).toHaveCount(0);

		// The other device hears at once.
		await expect(elsewhere.getByRole("heading", { name: "Your session has ended" })).toBeVisible();

		// This browser holds the new session, so the tab that was left open carries on with it.
		await expect(syncBadge(page)).toHaveText("Live");
		const after = unique("After the password changed");
		await createIssue(page, after);
		await expect(issueRow(page, after)).toBeVisible();

		// The old password opens nothing now, and the new one reaches what was written since.
		await signIn(person.password);
		await expect(elsewhere.getByRole("alert")).toBeVisible();
		await expect(elsewhere).toHaveURL(/\/login/);
		await signIn(newPassword);
		await expect(elsewhere).not.toHaveURL(/\/login/);
		await elsewhere.goto(`/${slug}/team/ENG`);
		await expect(issueRow(elsewhere, after)).toBeVisible();
	} finally {
		await elsewhereContext.close();
	}
});

test("someone signs out everywhere with no password, and a copy of their cookie stops working", async ({
	page,
	context,
	browser,
}) => {
	const { person, slug } = await startWorkspace(page);
	const before = unique("Before signing out everywhere");
	await createIssue(page, before);
	// Reloaded, so nothing from making the workspace is still moving when the session ends.
	await page.reload();
	await expect(issueRow(page, before)).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");

	const elsewhereContext = await newBrowserContext(browser);
	const copyContext = await newBrowserContext(browser);
	try {
		// Whoever stole this browser's cookie has the same session as this browser.
		await copyContext.addCookies(await context.cookies());
		const copy = await copyContext.newPage();
		await copy.goto("/");
		await expect(copy).not.toHaveURL(/\/login/);

		const elsewhere = await elsewhereContext.newPage();
		const signIn = async (where: typeof elsewhere) => {
			await where.goto("/login");
			await waitForHydration(where);
			await where.getByLabel("Email").fill(person.email);
			await where.getByLabel("Password").fill(person.password);
			await where.getByRole("button", { name: "Sign in", exact: true }).click();
			await expect(where).not.toHaveURL(/\/login/);
		};
		await signIn(elsewhere);
		await elsewhere.goto(`/${slug}/team/ENG`);
		await expect(issueRow(elsewhere, before)).toBeVisible();
		await expect(syncBadge(elsewhere)).toHaveText("Live");

		const account = await context.newPage();
		await account.goto("/settings/account");
		await waitForHydration(account);
		await account.evaluate(() => {
			window.localStorage.setItem(
				"gateweave.track.pendingInvitation",
				JSON.stringify({
					invitations: {
						"pending-invitation": {
							expiresAt: Date.now() + 60_000,
							updatedAt: Date.now(),
							flow: "pending-flow",
						},
					},
				}),
			);
		});
		await account.getByRole("button", { name: "Sign out everywhere" }).click();
		await expect(
			account.getByRole("heading", { name: "You are signed out everywhere" }),
		).toBeVisible();
		expect(
			await account.evaluate(() =>
				window.localStorage.getItem("gateweave.track.pendingInvitation"),
			),
		).toBeNull();

		// The other device hears at once, and this browser's other tab goes with its local copy.
		await expect(elsewhere.getByRole("heading", { name: "Your session has ended" })).toBeVisible();
		await expect(page).toHaveURL(/\/login/);
		await copy.goto("/");
		await expect(copy).toHaveURL(/\/login/);

		await account.getByRole("link", { name: "Back to sign-in" }).click();
		await expect(account).toHaveURL(/\/login/);
		await signIn(account);
		await account.goto(`/${slug}/team/ENG`);
		await expect(issueRow(account, before)).toBeVisible();
	} finally {
		await elsewhereContext.close();
		await copyContext.close();
	}
});

test("a reset visit without a token becomes an invalid link", async ({ page }) => {
	await page.goto("/reset-password");
	await waitForHydration(page);
	await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
	await expect(page.getByRole("link", { name: "Send a new link" })).toBeVisible();
});

test("a reset response for a replaced token does not end the new link", async ({ page }) => {
	const posts: unknown[] = [];
	let releaseFirst!: () => void;
	const firstAnswered = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	await page.route("**/api/auth/reset-password", async (route) => {
		const body = route.request().postDataJSON();
		posts.push(body);
		if (body.token === "replaced-fragment-token") await firstAnswered;
		await route.fulfill(
			body.token === "replaced-fragment-token"
				? {
						status: 400,
						contentType: "application/json",
						body: JSON.stringify({ code: "INVALID_TOKEN", message: "Invalid token" }),
					}
				: { status: 200, contentType: "application/json", body: "{}" },
		);
	});

	await page.goto("/reset-password#replaced-fragment-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect.poll(() => posts.length).toBe(1);

	await page.evaluate(() => {
		window.location.hash = "fresh-fragment-token";
	});
	const firstResponse = page.waitForResponse("**/api/auth/reset-password");
	releaseFirst();
	await firstResponse;

	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
	await page.getByLabel("New password", { exact: true }).fill("another-new-password");
	await page.getByLabel("Repeat it").fill("another-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(2);
	expect(posts[1]).toMatchObject({ token: "fresh-fragment-token" });
	await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
});

test("a reset submit with no token left keeps the form usable", async ({ page }) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		posts.push(route.request().postDataJSON());
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password#dropped-fragment-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");

	// The fragment is dropped without a hashchange, so the page still shows the form, but
	// there is nothing left to submit: no fragment, no query token.
	await page.evaluate(() => {
		window.history.replaceState(null, "", window.location.pathname);
	});
	await page.getByRole("button", { name: "Change password" }).click();

	// Nothing was sent, and the early return left nothing locked.
	await expect(page.getByRole("button", { name: "Change password" })).toBeEnabled();
	await page.waitForTimeout(500);
	expect(posts).toHaveLength(0);
});

for (const update of ["hashchange", "replaceState"] as const) {
	test(`the reset form uses the current fragment on ${update} submission`, async ({ page }) => {
		const posts: unknown[] = [];
		await page.route("**/api/auth/reset-password", async (route) => {
			posts.push(route.request().postDataJSON());
			await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
		});

		await page.goto("/reset-password#older-fragment-token");
		await waitForHydration(page);
		await page.getByLabel("New password", { exact: true }).fill("a-new-password");
		await page.getByLabel("Repeat it").fill("a-new-password");

		// Both submissions happen before React catches up. replaceState also skips hashchange.
		await page.evaluate((update) => {
			if (update === "replaceState") {
				window.history.replaceState(window.history.state, "", "#submitted-fragment-token");
			} else {
				window.location.hash = "submitted-fragment-token";
			}
			(document.querySelector("form") as HTMLFormElement | null)?.requestSubmit();
		}, update);

		await expect.poll(() => posts.length).toBe(1);
		expect(posts[0]).toMatchObject({ token: "submitted-fragment-token" });
		await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
	});
}

test("a reset success for a replaced token does not complete the new link", async ({ page }) => {
	const posts: unknown[] = [];
	let releaseFirst!: () => void;
	const firstAnswered = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	await page.route("**/api/auth/reset-password", async (route) => {
		const body = route.request().postDataJSON();
		posts.push(body);
		if (body.token === "replaced-success-token") await firstAnswered;
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password#replaced-success-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect.poll(() => posts.length).toBe(1);

	await page.evaluate(() => {
		window.location.hash = "fresh-fragment-token";
	});
	const firstResponse = page.waitForResponse("**/api/auth/reset-password");
	releaseFirst();
	await firstResponse;

	// The held success belongs to the replaced link; the new link must not inherit it.
	await expect(page.getByRole("heading", { name: "Password changed" })).not.toBeVisible();
	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
});

test("the reset form submits the current fragment, not a query token", async ({ page }) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		posts.push(route.request().postDataJSON());
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password?token=query-token#first-fragment-token");
	await waitForHydration(page);
	await page.evaluate(() => {
		window.location.hash = "current-fragment-token";
	});
	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(1);
	expect(posts[0]).toMatchObject({ token: "current-fragment-token" });
});

test("a fresh reset fragment replaces the last link's outcome", async ({ page }) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		const body = route.request().postDataJSON();
		posts.push(body);
		if (body.token === "expired-fragment-token") {
			await route.fulfill({
				status: 400,
				contentType: "application/json",
				body: JSON.stringify({ code: "INVALID_TOKEN", message: "Invalid token" }),
			});
			return;
		}
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password#expired-fragment-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();

	await page.evaluate(() => {
		window.location.hash = "fresh-fragment-token";
	});
	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
	await page.getByLabel("New password", { exact: true }).fill("another-new-password");
	await page.getByLabel("Repeat it").fill("another-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(2);
	expect(posts[1]).toMatchObject({ token: "fresh-fragment-token" });
	await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
});

test("a legacy reset link still submits its query token", async ({ page }) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		posts.push(route.request().postDataJSON());
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password?token=legacy-query-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(1);
	expect(posts[0]).toMatchObject({ token: "legacy-query-token" });
});

test("a new legacy reset link replaces the previous link's error", async ({ page }) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		const body = route.request().postDataJSON();
		posts.push(body);
		await route.fulfill(
			body.token === "old-query-token"
				? {
						status: 400,
						contentType: "application/json",
						body: JSON.stringify({ code: "INVALID_TOKEN", message: "Invalid token" }),
					}
				: { status: 200, contentType: "application/json", body: "{}" },
		);
	});

	await page.goto("/reset-password?token=old-query-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();

	await page.evaluate(() => {
		window.history.pushState(window.history.state, "", "?token=current-query-token");
	});
	await expect(page).toHaveURL(/token=current-query-token/);
	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
	await page.getByLabel("New password", { exact: true }).fill("another-new-password");
	await page.getByLabel("Repeat it").fill("another-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(2);
	expect(posts[1]).toMatchObject({ token: "current-query-token" });
	await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
});

test("an earlier legacy reset response leaves the current link usable", async ({ page }) => {
	const posts: unknown[] = [];
	let releaseFirst!: () => void;
	const firstAnswered = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	await page.route("**/api/auth/reset-password", async (route) => {
		const body = route.request().postDataJSON();
		posts.push(body);
		if (body.token === "pending-query-token") await firstAnswered;
		await route.fulfill(
			body.token === "pending-query-token"
				? {
						status: 400,
						contentType: "application/json",
						body: JSON.stringify({ code: "INVALID_TOKEN", message: "Invalid token" }),
					}
				: { status: 200, contentType: "application/json", body: "{}" },
		);
	});

	await page.goto("/reset-password?token=pending-query-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect.poll(() => posts.length).toBe(1);
	await expect(page.getByRole("button", { name: "Change password" })).toBeDisabled();

	await page.evaluate(() => {
		window.history.pushState(window.history.state, "", "?token=current-query-token");
	});
	await expect(page.getByRole("button", { name: "Change password" })).toBeEnabled();
	const firstResponse = page.waitForResponse("**/api/auth/reset-password");
	releaseFirst();
	await firstResponse;
	await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
	await page.getByLabel("New password", { exact: true }).fill("another-new-password");
	await page.getByLabel("Repeat it").fill("another-new-password");
	await page.getByRole("button", { name: "Change password" }).click();

	await expect.poll(() => posts.length).toBe(2);
	expect(posts[1]).toMatchObject({ token: "current-query-token" });
	await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
});

test("a legacy reset submit reads the current query before the page rerenders", async ({
	page,
}) => {
	const posts: unknown[] = [];
	await page.route("**/api/auth/reset-password", async (route) => {
		posts.push(route.request().postDataJSON());
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});

	await page.goto("/reset-password?token=earlier-query-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.evaluate(() => {
		window.history.replaceState(window.history.state, "", "?token=submitted-query-token");
		(document.querySelector("form") as HTMLFormElement | null)?.requestSubmit();
	});

	await expect.poll(() => posts.length).toBe(1);
	expect(posts[0]).toMatchObject({ token: "submitted-query-token" });
	await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
});

test("returning to a legacy reset link keeps its pending result", async ({ page }) => {
	let releaseResponse!: () => void;
	const responseReady = new Promise<void>((resolve) => {
		releaseResponse = resolve;
	});
	await page.route("**/api/auth/reset-password", async (route) => {
		await responseReady;
		await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
	});
	await page.goto("/reset-password?token=first-query-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	const submit = page.getByRole("button", { name: "Change password" });
	await submit.click();
	try {
		await expect(submit).toBeDisabled();
		await page.evaluate(() => {
			window.history.pushState(window.history.state, "", "?token=other-query-token");
		});
		await expect(submit).toBeEnabled();
		await page.evaluate(() => window.history.back());
		await expect(page).toHaveURL(/token=first-query-token/);
		await expect(submit).toBeDisabled();
	} finally {
		releaseResponse();
	}
	await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
});

test("changing a hidden query fallback keeps the fragment form's outcome", async ({ page }) => {
	await page.route("**/api/auth/reset-password", async (route) => {
		await route.fulfill({
			status: 400,
			contentType: "application/json",
			body: JSON.stringify({ code: "INVALID_TOKEN", message: "Invalid token" }),
		});
	});

	await page.goto("/reset-password?token=old-query-token#active-fragment-token");
	await waitForHydration(page);
	await page.getByLabel("New password", { exact: true }).fill("a-new-password");
	await page.getByLabel("Repeat it").fill("a-new-password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();

	await page.evaluate(() => {
		window.history.pushState(
			window.history.state,
			"",
			"?token=other-query-token#active-fragment-token",
		);
	});
	await expect(page).toHaveURL(/token=other-query-token#active-fragment-token/);
	await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
});

// The link in a verification email. The server under test sends no email, so the answers are made up
// here; the real ones are in test/verify-email.test.ts.
test("opening a verification link asks for the password, and only the button confirms", async ({
	page,
}) => {
	const presses: unknown[] = [];
	const urls: string[] = [];
	page.on("request", (request) => urls.push(request.url()));
	const press = page.waitForRequest("**/api/auth/confirm-address");
	await page.route("**/api/auth/confirm-address/link", (route) =>
		route.fulfill({
			json: { email: "ada@example.com", confirmed: false, signedIn: false, hasPassword: true },
		}),
	);
	await page.route("**/api/auth/confirm-address", async (route) => {
		const body = route.request().postDataJSON();
		presses.push(body);
		await route.fulfill(
			body.password === "the-right-password"
				? { json: { confirmed: true, signedIn: false } }
				: {
						status: 400,
						json: { code: "INVALID_PASSWORD", message: "That password is not right." },
					},
		);
	});

	await page.goto("/verify-email?callbackURL=%2Finvite#a-signed-token");
	await waitForHydration(page);
	await expect(page.getByText("ada@example.com")).toBeVisible();
	await expect(page.getByRole("link", { name: "reset its password" })).toBeVisible();
	expect(presses).toEqual([]);

	const confirm = page.getByRole("button", { name: "Confirm my address" });
	await page.getByLabel("Password").fill("not-that-password");
	await confirm.click();
	await expect(page.getByRole("alert")).toHaveText("That password is not right.");
	// The page sends no referrer, and its press must still say where it comes from.
	expect((await (await press).allHeaders()).origin).toBe(new URL(page.url()).origin);
	await page.getByLabel("Password").fill("the-right-password");
	await confirm.click();
	await expect(page).toHaveURL((url) => url.pathname === "/login");
	expect(new URL(page.url()).searchParams.get("redirect")).toBe("/invite");
	await expect(page.getByLabel("Email")).toHaveValue("ada@example.com");
	expect(presses).toEqual([
		{ token: "a-signed-token", password: "not-that-password" },
		{ token: "a-signed-token", password: "the-right-password" },
	]);
	expect(urls.some((url) => url.includes("a-signed-token"))).toBe(false);
});

test("a verification link that no longer works says so, and offers signing in", async ({
	page,
}) => {
	await page.goto("/verify-email#not-a-token");
	await waitForHydration(page);
	await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
	await page.getByRole("link", { name: "Sign in" }).click();
	await expect(page).toHaveURL((url) => url.pathname === "/login");
	expect(new URL(page.url()).searchParams.get("redirect")).toBe("/verify-email");
});
