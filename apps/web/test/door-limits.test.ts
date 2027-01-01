import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTrack } from "./track-worker";

// What the public doors take, through the built Worker.

const origin = "https://track.test";
const PASSWORD = "a-long-test-password";

let track: Awaited<ReturnType<typeof startTrack>>;

beforeAll(async () => {
	track = await startTrack(origin);
});

afterAll(async () => {
	await track?.dispose();
});

let clients = 0;

/** Each request from a client of its own, so no limit per client gets in the way. */
function api(path: string, body: object, cookie?: string) {
	clients += 1;
	return track.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			origin,
			"cf-connecting-ip": `198.51.${Math.floor(clients / 250)}.${(clients % 250) + 1}`,
			"content-type": "application/json",
			...(cookie && { cookie }),
		},
		body: JSON.stringify(body),
	});
}

async function signUp(email: string) {
	const response = await api("/sign-up/email", { name: "Noor", email, password: PASSWORD });
	expect(response.status).toBe(200);
	return response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(";")[0])
		.join("; ");
}

describe("a client registration", () => {
	const register = (name: string) =>
		api("/oauth2/register", {
			client_name: name,
			redirect_uris: ["http://127.0.0.1:8912/callback"],
			token_endpoint_auth_method: "none",
		});
	const count = async () =>
		(await track.db.prepare("SELECT count(*) AS n FROM oauth_client").first<{ n: number }>())?.n;

	it("is taken at an ordinary size, and refused over 16 KB before anything is stored", async () => {
		expect((await register("A tool")).status).toBeLessThan(300);
		const before = await count();
		const large = await register("n".repeat(20_000));
		expect(large.status).toBe(413);
		expect(await large.json()).toMatchObject({ error: "invalid_client_metadata" });
		expect(await count()).toBe(before);
	});
});

describe("owning workspaces", () => {
	it("stops at 20, and leaves those already owned", async () => {
		const cookie = await signUp("owner@doors.test");
		const create = (n: number) =>
			api("/organization/create", { name: `Space ${n}`, slug: `doors-space-${n}` }, cookie);
		expect((await create(1)).status).toBe(200);
		// The other nineteen as rows, since creating is also limited per minute.
		const { userId, organizationId } = (await track.db
			.prepare("SELECT user_id AS userId, organization_id AS organizationId FROM member")
			.first<{ userId: string; organizationId: string }>()) ?? { userId: "", organizationId: "" };
		for (let n = 2; n <= 20; n++) {
			await track.db.batch([
				track.db
					.prepare(
						"INSERT INTO organization (id, name, slug, created_at) SELECT ?, name, ?, created_at FROM organization WHERE id = ?",
					)
					.bind(`seeded-${n}`, `seeded-${n}`, organizationId),
				track.db
					.prepare(
						"INSERT INTO member (id, organization_id, user_id, role, created_at) SELECT ?, ?, ?, 'owner', created_at FROM organization WHERE id = ?",
					)
					.bind(`seat-${n}`, `seeded-${n}`, userId, organizationId),
			]);
		}
		const refused = await create(21);
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({
			message: expect.stringContaining("20 workspaces"),
		});
	});
});

describe("invitation emails of a new account", () => {
	it("are ten in its first day", async () => {
		const cookie = await signUp("inviter@doors.test");
		await track.db
			.prepare("UPDATE user SET email_verified = 1 WHERE email = ?")
			.bind("inviter@doors.test")
			.run();
		const made = await api(
			"/organization/create",
			{ name: "Invites", slug: "doors-invites" },
			cookie,
		);
		expect(made.status).toBe(200);
		const { id } = (await made.json()) as { id: string };
		for (let n = 1; n <= 12; n++) {
			const invited = await api(
				"/organization/invite-member",
				{ email: `guest-${n}@doors.test`, role: "member", organizationId: id },
				cookie,
			);
			expect(invited.status).toBe(200);
		}
		const sent = async () =>
			(await track.emails()).filter((email) => email.to.startsWith("guest-")).length;
		for (let attempt = 0; attempt < 100; attempt++) {
			if ((await sent()) >= 10) break;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await sent()).toBe(10);
	});
});
