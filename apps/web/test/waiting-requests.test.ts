import { afterAll, beforeAll, expect, it } from "vitest";
import type { WaitingRequests } from "../src/lib/waiting";
import { serverFunctions } from "./server-functions";
import { startTrack } from "./track-worker";

// What waits for a member (the Overview page) is read as the signed-in member of that workspace.
// Which comments wait for whom is tested in packages/sync-server/test/waiting.test.ts.

const origin = "https://track.test";
const client = "203.0.113.171";

let track: Awaited<ReturnType<typeof startTrack>>;

beforeAll(async () => {
	track = await startTrack(origin);
});

afterAll(async () => {
	await track?.dispose();
});

function post(path: string, body: object, cookie?: string) {
	return track.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			origin,
			"cf-connecting-ip": client,
			"content-type": "application/json",
			...(cookie && { cookie }),
		},
		body: JSON.stringify(body),
	});
}

async function signUp(name: string, email: string) {
	const response = await post("/sign-up/email", { name, email, password: "a-long-test-password" });
	expect(response.status, await response.clone().text()).toBe(200);
	return response.headers
		.getSetCookie()
		.map((each) => each.split(";")[0])
		.join("; ");
}

it("answers members only", async () => {
	const member = await signUp("Mia Member", "mia@waiting.test");
	const stranger = await signUp("Stan Stranger", "stan@waiting.test");
	const made = await post("/organization/create", { name: "Waiting", slug: "waiting" }, member);
	expect(made.status, await made.clone().text()).toBe(200);

	const serverFn = serverFunctions(origin, track.fetch as typeof fetch, () => client);
	const ask = (cookie?: string, workspace = "waiting") =>
		serverFn<WaitingRequests | null>("getWaitingRequests", "GET", { workspace }, { cookie });

	expect((await ask(member)).result).toEqual({ requests: [], more: false });
	expect((await ask(stranger)).result).toBeNull();
	expect((await ask(undefined)).result).toBeNull();
	// The same answer as for a workspace that does not exist.
	expect((await ask(stranger, "nowhere")).result).toBeNull();
});
