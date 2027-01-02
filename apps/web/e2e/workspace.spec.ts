import { expect, newBrowserContext, test } from "./fixtures";
import {
	createFirstTeam,
	createIssue,
	createWorkspace,
	issueRow,
	joinByInvitation,
	newPerson,
	signUp,
	startWorkspace,
	syncBadge,
	teamUrl,
	unique,
	waitForHydration,
} from "./helpers";
import { Network } from "./network";

test("sign up, create a workspace and a team, and file the first issue", async ({ page }) => {
	await signUp(page);
	const { slug } = await createWorkspace(page);
	await createFirstTeam(page, slug);

	const title = unique("First issue");
	await createIssue(page, title);
	await expect(issueRow(page, title)).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");
});

test("a new workspace can start with a guided team and its issues", async ({ page }) => {
	await signUp(page);
	await createWorkspace(page, { guided: true });
	await expect(issueRow(page, "Welcome to Track")).toBeVisible();
	await expect(issueRow(page, "Press C to create an issue")).toBeVisible();
	await expect(syncBadge(page)).toHaveText("Live");
});

test("an empty workspace offers the guided team on its first-team page", async ({ page }) => {
	await signUp(page);
	const { slug } = await createWorkspace(page);
	await page.getByRole("button", { name: "Start with a guided team" }).click();
	await expect(page).toHaveURL(teamUrl(slug));
	await expect(issueRow(page, "Welcome to Track")).toBeVisible();
});

test("the new-issue dialog stays within a short window, its button in reach", async ({ page }) => {
	const { slug } = await startWorkspace(page);
	await page.setViewportSize({ width: 1280, height: 520 });
	await page.goto(`/${slug}/team/ENG`);
	// Until the workspace has loaded it has no teams, and the button offers to make one instead.
	await expect(syncBadge(page)).toHaveText("Live");
	await page.getByRole("button", { name: "New issue" }).first().click();
	const dialog = page.getByRole("dialog", { name: "New issue" });
	const title = unique("Long description");
	await dialog.getByLabel("Title").fill(title);
	await dialog
		.getByLabel("Description")
		.fill(Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n"));

	// Opened a fifth of the way down, the dialog ran past the bottom of the window, and so did its
	// button, whatever it scrolled.
	const box = await dialog.boundingBox();
	expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(520);
	const create = dialog.getByRole("button", { name: "Create issue" });
	await create.scrollIntoViewIfNeeded();
	await expect(create).toBeInViewport({ ratio: 1 });
	await create.click();
	await expect(dialog).toBeHidden();
	await expect(issueRow(page, title)).toBeVisible();
});

test("an edit in one tab appears in another without a reload", async ({ page, context }) => {
	const { slug } = await startWorkspace(page);
	const other = await context.newPage();
	await other.goto(`/${slug}/team/ENG`);
	await expect(syncBadge(other)).toHaveText("Live");

	const fromFirst = unique("From the first tab");
	await createIssue(page, fromFirst);
	await expect(issueRow(other, fromFirst)).toBeVisible();

	const fromSecond = unique("From the second tab");
	await createIssue(other, fromSecond);
	await expect(issueRow(page, fromSecond)).toBeVisible();
});

test("leaving a workspace goes back to the person's workspaces, and takes their other tab along", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		const guest = await joinByInvitation(page, guestPage, workspace);
		const otherTab = await guestContext.newPage();
		await otherTab.goto(`/${workspace.slug}/team/ENG`);
		await expect(syncBadge(otherTab)).toHaveText("Live");

		await guestPage.goto(`/${workspace.slug}/settings/members`);
		await guestPage.getByRole("button", { name: `More for ${guest.name}` }).click();
		await guestPage.getByRole("menuitem", { name: `Leave ${workspace.name}` }).click();
		let reloads = 0;
		guestPage.on("load", () => {
			reloads += 1;
		});
		await guestPage.getByRole("button", { name: "Leave", exact: true }).click();

		await expect(guestPage.getByText(`You left ${workspace.name}`)).toBeVisible();
		await expect(guestPage.getByRole("heading", { name: "Workspaces" })).toBeVisible();
		await expect(
			otherTab.getByRole("heading", { name: /no longer have access|Workspace not found/ }),
		).toBeVisible();
		// The other tab deletes this device's copy as soon as it hears, which must not reload this one
		// on its way out and take the message with it. A reload would come a moment after that delete,
		// as the tab asks the server first, so nothing shows it has not happened but waiting.
		await guestPage.waitForTimeout(1_500);
		expect(reloads).toBe(0);
	} finally {
		await guestContext.close();
	}
});

test("an invitation cannot be answered before its page's script has run", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	// No service worker in the guest's browser, so the page's scripts come over the network, where
	// this test can hold them back.
	const guestContext = await newBrowserContext(browser, { serviceWorkers: "block" });
	let release = () => {};
	try {
		const guestPage = await guestContext.newPage();
		const guest = await signUp(guestPage, newPerson("guest"));
		await page.goto(`/${workspace.slug}/settings/members`);
		await page.getByLabel("Email address").fill(guest.email);
		await page.getByRole("button", { name: "Create invite link" }).click();
		const link = await page.getByLabel("Invite link").inputValue();

		// A slow connection: the page is there to read and press well before its script is. Pressed
		// then, a button that looked ready did nothing, and the guest stayed on the invitation.
		const arrived = new Promise<void>((resolve) => {
			release = resolve;
		});
		await guestPage.route(/\/assets\/[^/]+\.js$/, async (route) => {
			await arrived;
			await route.continue();
		});
		// Links made before the fragment form still open their invitation until they expire.
		const invitationId = decodeURIComponent(new URL(link).hash.slice(1));
		const legacyLink = new URL(`/invite/${encodeURIComponent(invitationId)}`, link).href;
		await guestPage.goto(legacyLink, { waitUntil: "commit" });
		const join = guestPage.getByRole("button", { name: `Join ${workspace.name}` });
		await expect(join).toBeDisabled();
		await expect(guestPage.getByRole("button", { name: "Decline" })).toBeDisabled();

		release();
		await join.click();
		await expect(guestPage).toHaveURL(new RegExp(`/${workspace.slug}(/team/ENG)?$`));
	} finally {
		release();
		// Scripts still on their way must not fail the test as the browser closes under them.
		await guestContext.unrouteAll({ behavior: "ignoreErrors" });
		await guestContext.close();
	}
});

test("a changed invitation fragment replaces the invitation on the page", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	await page.goto(`/${workspace.slug}/settings/members`);
	await page.getByLabel("Email address").fill(newPerson("guest").email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await guestPage.goto(link);
		await waitForHydration(guestPage);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();

		await guestPage.evaluate(() => {
			window.location.hash = "missing-invitation";
		});
		await expect(
			guestPage.getByRole("heading", { name: "This invitation is no longer valid" }),
		).toBeVisible();
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toHaveCount(0);
	} finally {
		await guestContext.close();
	}
});

test("an invitee can retry joining after the network returns", async ({ page, browser }) => {
	const workspace = await startWorkspace(page);
	const guestContext = await newBrowserContext(browser);
	try {
		const network = await Network.attach(guestContext);
		const guestPage = await guestContext.newPage();
		const guest = await signUp(guestPage, newPerson("guest"));
		await page.goto(`/${workspace.slug}/settings/members`);
		await page.getByLabel("Email address").fill(guest.email);
		await page.getByRole("button", { name: "Create invite link" }).click();
		const link = await page.getByLabel("Invite link").inputValue();
		expect(link).toContain("/invite#");
		const invitationId = decodeURIComponent(new URL(link).hash.slice(1));
		const requestUrls: string[] = [];
		guestPage.on("request", (request) => requestUrls.push(request.url()));

		await guestPage.goto(link);
		await waitForHydration(guestPage);
		const join = guestPage.getByRole("button", { name: `Join ${workspace.name}` });
		const decline = guestPage.getByRole("button", { name: "Decline" });
		await expect(join).toBeEnabled();
		expect(new URL(guestPage.url()).hash).toBe("");
		expect(requestUrls.some((url) => url.includes(invitationId))).toBe(false);
		await network.goOffline();
		await join.click();
		await expect(guestPage.getByText("Could not join")).toBeVisible();
		await expect(guestPage.getByText("Check your connection and try again.")).toBeVisible();
		await expect(join).toBeEnabled();
		await expect(decline).toBeEnabled();

		await network.goOnline();
		await join.click();
		await expect(guestPage).toHaveURL(new RegExp(`/${workspace.slug}(/team/ENG)?$`));
		expect(
			await guestPage.evaluate(() => localStorage.getItem("gateweave.track.pendingInvitation")),
		).toBeNull();
	} finally {
		await guestContext.close();
	}
});

test("a second person who joined by invitation link sees edits live", async ({ page, browser }) => {
	const workspace = await startWorkspace(page);
	const { slug } = workspace;

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await joinByInvitation(page, guestPage, workspace);
		await expect(guestPage).toHaveURL(new RegExp(`/${slug}(/team/ENG)?$`));

		const fromOwner = unique("From the owner");
		await page.goto(`/${slug}/team/ENG`);
		await createIssue(page, fromOwner);
		await expect(issueRow(guestPage, fromOwner)).toBeVisible();

		await guestPage.goto(`/${slug}/team/ENG`);
		const fromGuest = unique("From the guest");
		await createIssue(guestPage, fromGuest);
		await expect(issueRow(page, fromGuest)).toBeVisible();
	} finally {
		await guestContext.close();
	}
});

test("a bare invitation page asks for the link again instead of calling it dead", async ({
	browser,
}) => {
	const context = await newBrowserContext(browser);
	try {
		const page = await context.newPage();
		await signUp(page);
		await page.goto("/invite");
		await waitForHydration(page);
		await expect(
			page.getByRole("heading", { name: "Open your invitation link again" }),
		).toBeVisible();
		await expect(
			page.getByRole("heading", { name: "This invitation is no longer valid" }),
		).toHaveCount(0);
	} finally {
		await context.close();
	}
});

test("a failed invitation preview retries with the id kept in memory", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	await page.goto(`/${workspace.slug}/settings/members`);
	await waitForHydration(page);
	await page.getByLabel("Email address").fill(newPerson("guest").email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").first().inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		await guestContext.addInitScript(() => {
			const getItem = Storage.prototype.getItem;
			const setItem = Storage.prototype.setItem;
			const removeItem = Storage.prototype.removeItem;
			Object.defineProperty(Storage.prototype, "getItem", {
				value(key: string) {
					if (key.includes("pendingInvitation")) throw new Error("storage blocked");
					return getItem.call(this, key);
				},
			});
			Object.defineProperty(Storage.prototype, "setItem", {
				value(key: string, value: string) {
					if (key.includes("pendingInvitation")) throw new Error("storage blocked");
					setItem.call(this, key, value);
				},
			});
			Object.defineProperty(Storage.prototype, "removeItem", {
				value(key: string) {
					if (key.includes("pendingInvitation")) throw new Error("storage blocked");
					removeItem.call(this, key);
				},
			});
		});
		let abortedPreview = false;
		await guestContext.route("**/*", async (route) => {
			const request = route.request();
			if (!abortedPreview && request.method() === "POST") {
				abortedPreview = true;
				await route.abort();
				return;
			}
			await route.continue();
		});
		const guestPage = await guestContext.newPage();
		await guestPage.goto(link);
		await waitForHydration(guestPage);
		await expect(
			guestPage.getByRole("heading", { name: "The invitation could not be opened" }),
		).toBeVisible();

		await guestPage.getByRole("button", { name: "Try again" }).click();
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		await expect(guestPage.getByText("could not keep the invitation")).toBeVisible();
	} finally {
		await guestContext.close();
	}
});

test("sign-out clears invitation handoffs except for the invite page's account switch", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	const key = "gateweave.track.pendingInvitation";

	// An ordinary sign-out leaves no bearer handoff on a shared device.
	await page.evaluate((storageKey) => {
		localStorage.setItem(
			storageKey,
			JSON.stringify({
				invitations: {
					"stored-invitation": {
						expiresAt: Date.now() + 60_000,
						updatedAt: 1,
						flow: "stored-flow",
					},
				},
			}),
		);
	}, key);
	await page.getByRole("button", { name: workspace.name }).click();
	await page.getByRole("menuitem", { name: "Sign out" }).click();
	await expect(page.getByRole("heading", { name: "Sign in to Gateweave Track" })).toBeVisible();
	expect(await page.evaluate((storageKey) => localStorage.getItem(storageKey), key)).toBeNull();

	// Switching account from the invitation itself is not an ordinary sign-out: the handoff is
	// what brings the invited person back to the same invitation.
	const guest = newPerson("guest");
	// The owner signed out above, so sign the owner back in before making the invitation.
	await page.getByLabel("Email").fill(workspace.person.email);
	await page.getByLabel("Password").fill(workspace.person.password);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("heading", { name: "Workspaces" })).toBeVisible();
	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await signUp(guestPage, newPerson("wrong-account"));
		await page.goto(`/${workspace.slug}/settings/members`);
		await page.getByLabel("Email address").fill(guest.email);
		await page.getByRole("button", { name: "Create invite link" }).click();
		const link = await page.getByLabel("Invite link").inputValue();
		const invitationId = decodeURIComponent(new URL(link).hash.slice(1));

		await guestPage.goto(link);
		await waitForHydration(guestPage);
		await guestPage.getByRole("button", { name: "Switch account" }).click();
		await expect(
			guestPage.getByRole("heading", { name: "Sign in to Gateweave Track" }),
		).toBeVisible();
		const kept = await guestPage.evaluate((storageKey) => localStorage.getItem(storageKey), key);
		expect(kept).toContain(invitationId);
		expect(kept).toContain("flow");
	} finally {
		await guestContext.close();
	}
});

test("opening an invitation twice keeps the second sign-up on the first flow", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	const guest = newPerson("reopened-guest");
	await page.goto(`/${workspace.slug}/settings/members`);
	await page.getByLabel("Email address").fill(guest.email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await guestPage.goto(link);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		await guestPage.goto(link);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		const signUpLink = await guestPage
			.getByRole("link", { name: "Create an account" })
			.getAttribute("href");
		if (!signUpLink) throw new Error("The invitation has no sign-up link");

		await guestPage.goto(signUpLink);
		await waitForHydration(guestPage);
		await guestPage.getByLabel("Name").fill(guest.name);
		await guestPage.getByLabel("Password").fill(guest.password);
		await guestPage.getByRole("button", { name: "Create account" }).click();
		await expect(guestPage.getByRole("button", { name: `Join ${workspace.name}` })).toBeVisible();
	} finally {
		await guestContext.close();
	}
});

test("interleaved invitation sign-ups return to their own invitation", async ({
	page,
	browser,
}) => {
	const workspace = await startWorkspace(page);
	const first = newPerson("first-guest");
	const second = newPerson("second-guest");

	async function createInvite(email: string) {
		await page.goto(`/${workspace.slug}/settings/members`);
		await page.getByLabel("Email address").fill(email);
		await page.getByRole("button", { name: "Create invite link" }).click();
		return page.getByLabel("Invite link").inputValue();
	}

	const firstLink = await createInvite(first.email);
	const secondLink = await createInvite(second.email);
	const firstId = decodeURIComponent(new URL(firstLink).hash.slice(1));
	const secondId = decodeURIComponent(new URL(secondLink).hash.slice(1));

	const guestContext = await newBrowserContext(browser);
	try {
		const guestPage = await guestContext.newPage();
		await guestPage.goto(firstLink);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		const firstSignUp = await guestPage
			.getByRole("link", { name: "Create an account" })
			.getAttribute("href");
		if (!firstSignUp) throw new Error("The first invitation has no sign-up link");

		await guestPage.goto(secondLink);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		const secondSignUp = await guestPage
			.getByRole("link", { name: "Create an account" })
			.getAttribute("href");
		if (!secondSignUp) throw new Error("The second invitation has no sign-up link");

		expect(firstSignUp).not.toBe(secondSignUp);
		expect(decodeURIComponent(firstSignUp)).toContain("flow=");
		expect(firstSignUp).not.toContain(encodeURIComponent(firstId));
		expect(secondSignUp).not.toContain(encodeURIComponent(secondId));

		await guestPage.goto(firstSignUp);
		await waitForHydration(guestPage);
		await guestPage.getByLabel("Name").fill(first.name);
		await guestPage.getByLabel("Password").fill(first.password);
		await guestPage.getByRole("button", { name: "Create account" }).click();

		const join = guestPage.getByRole("button", { name: `Join ${workspace.name}` });
		await expect(join).toBeVisible();
		await join.click();
		await expect(guestPage).toHaveURL(new RegExp(`/${workspace.slug}(/team/ENG)?$`));

		const left = await guestPage.evaluate(() =>
			localStorage.getItem("gateweave.track.pendingInvitation"),
		);
		expect(left).not.toContain(firstId);
		expect(left).toContain(secondId);
	} finally {
		await guestContext.close();
	}
});

test("an invitation warns when local storage itself is unavailable", async ({ page, browser }) => {
	const workspace = await startWorkspace(page);
	await page.goto(`/${workspace.slug}/settings/members`);
	await page.getByLabel("Email address").fill(newPerson("guest").email);
	await page.getByRole("button", { name: "Create invite link" }).click();
	const link = await page.getByLabel("Invite link").inputValue();

	const guestContext = await newBrowserContext(browser);
	try {
		await guestContext.addInitScript(() => {
			Object.defineProperty(window, "localStorage", {
				configurable: true,
				get() {
					throw new Error("storage blocked");
				},
			});
		});
		const guestPage = await guestContext.newPage();
		await guestPage.goto(link);
		await expect(guestPage.getByRole("heading", { name: `Join ${workspace.name}` })).toBeVisible();
		await expect(guestPage.getByText("could not keep the invitation")).toBeVisible();
	} finally {
		await guestContext.close();
	}
});
