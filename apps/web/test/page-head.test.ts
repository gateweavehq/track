import { afterAll, beforeAll, expect, it } from "vitest";
import { startTrack } from "./track-worker";

const origin = "https://track.test";
let track: Awaited<ReturnType<typeof startTrack>>;
beforeAll(async () => {
	track = await startTrack(origin);
});
afterAll(async () => {
	await track?.dispose();
});

it.each([
	"/reset-password?token=sample",
	"/verify-email",
	"/invite/sample",
	"/settings/account",
	"/example",
])("keeps %s out of search", async (path) => {
	const response = await track.fetch(origin + path);
	expect(response.headers.get("x-robots-tag")).toBe("noindex");
});

it("keeps public pages discoverable and gives sign-in a share title", async () => {
	for (const path of ["/", "/login"]) {
		const response = await track.fetch(origin + path);
		expect(response.headers.get("x-robots-tag")).toBeNull();
	}
	const html = await (await track.fetch(origin + "/login")).text();
	expect(html).toContain("<title>Sign in · Gateweave Track</title>");
	expect(html).toContain('property="og:title" content="Sign in · Gateweave Track"');
	expect(html).toContain('property="og:description"');
	expect(html).toContain('name="twitter:title"');
});

it("names the account creation page", async () => {
	const response = await track.fetch(origin + "/login?mode=sign-up");
	expect(await response.text()).toContain("<title>Create your account · Gateweave Track</title>");
});

it("marks staging even on the public sign-in page", async () => {
	const staging = await startTrack(origin, { vars: { GATEWEAVE_ENVIRONMENT: "staging" } });
	try {
		expect((await staging.fetch(origin + "/login")).headers.get("x-robots-tag")).toBe("noindex");
	} finally {
		await staging.dispose();
	}
});

it("lets crawlers see the response headers", async () => {
	const response = await track.fetch(origin + "/robots.txt");
	expect(response.headers.get("content-type")).toContain("text/plain");
	expect(await response.text()).toBe("User-agent: *\nAllow: /\n");
});

it.each(["/missing.xml", "/admin"])("returns a real missing page for %s", async (path) => {
	const response = await track.fetch(origin + path);
	expect(response.status).toBe(404);
	expect(await response.text()).toContain("<title>Page not found · Gateweave Track</title>");
});

it.each(["/privacy", "/some-unused-name"])(
	"does not look up %s to choose a status",
	async (path) => {
		expect((await track.fetch(origin + path)).status).toBe(200);
	},
);

it("names the reset page without echoing the token in the title", async () => {
	const response = await track.fetch(origin + "/reset-password?token=sample");
	expect(await response.text()).toContain("<title>Choose a new password · Gateweave Track</title>");
});
