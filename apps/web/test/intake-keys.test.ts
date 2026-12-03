import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTrack } from "./track-worker";

// The one read that hands out a team's intake secrets (SEC-56): POST /api/intake/keys, for
// workspace admins only, never cached. The keys themselves never replicate.

const origin = "https://track.test";

let track: Awaited<ReturnType<typeof startTrack>>;
let workspaceId: string;
let ownerCookie: string;
let owner: { id: string; name: string; email: string; image: null; role: string };

async function signUp(name: string, email: string, client: string) {
	const response = await track.fetch(`${origin}/api/auth/sign-up/email`, {
		method: "POST",
		headers: { origin, "cf-connecting-ip": client, "content-type": "application/json" },
		body: JSON.stringify({ name, email, password: "a-long-test-password" }),
	});
	const { user } = (await response.json()) as { user: { id: string } };
	const cookie = response.headers
		.getSetCookie()
		.map((each) => each.split(";")[0])
		.join("; ");
	return { id: user.id, cookie };
}

function readKeys(cookie: string | null, team = "team-eng", workspace = workspaceId) {
	return track.fetch(`${origin}/api/intake/keys`, {
		method: "POST",
		headers: {
			origin,
			"content-type": "application/json",
			...(cookie ? { cookie } : {}),
		},
		body: JSON.stringify({ workspace, team }),
	});
}

beforeAll(async () => {
	track = await startTrack(origin);
	const signed = await signUp("Ines", "ines@keys.test", "203.0.113.91");
	ownerCookie = signed.cookie;
	const created = await track.fetch(`${origin}/api/auth/organization/create`, {
		method: "POST",
		headers: { origin, cookie: ownerCookie, "content-type": "application/json" },
		body: JSON.stringify({ name: "Acme", slug: "acme-keys" }),
	});
	workspaceId = ((await created.json()) as { id: string }).id;
	owner = {
		id: signed.id,
		name: "Ines",
		email: "ines@keys.test",
		image: null,
		role: "owner",
	};
	await track.mutate(workspaceId, owner, {
		name: "team.create",
		args: { id: "team-eng", key: "ENG", name: "Engineering" },
	});
	await track.mutate(workspaceId, owner, {
		name: "team.update",
		args: { id: "team-eng", patch: { intakeForm: true } },
	});
});

afterAll(async () => {
	await track?.dispose();
});

describe("POST /api/intake/keys", () => {
	it("hands an admin the team's keys, never cached", async () => {
		const response = await readKeys(ownerCookie);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		const keys = (await response.json()) as { formKey: string | null; emailKey: string | null };
		expect(keys.formKey).toMatch(/^[0-9a-f]{32}$/);
		expect(keys.emailKey).toBeNull();
		// The key is the one the public form answers to.
		const form = await track.fetch(`${origin}/request/${workspaceId}/${keys.formKey}`);
		expect(form.status).toBe(200);
	});

	it("refuses a stranger, a member who is not an admin, and cross-origin reads", async () => {
		expect((await readKeys(null)).status).toBe(404);

		const other = await signUp("Mara", "mara@keys.test", "203.0.113.92");
		// No membership at all: the same not-found as a missing workspace.
		expect((await readKeys(other.cookie)).status).toBe(404);

		// A member without the admin role, made directly since invitations need a verified address.
		await track.db
			.prepare(
				"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
			)
			.bind(crypto.randomUUID(), workspaceId, other.id, Date.now())
			.run();
		expect((await readKeys(other.cookie)).status).toBe(403);

		const cross = await track.fetch(`${origin}/api/intake/keys`, {
			method: "POST",
			headers: {
				origin: "https://elsewhere.test",
				cookie: ownerCookie,
				"content-type": "application/json",
			},
			body: JSON.stringify({ workspace: workspaceId, team: "team-eng" }),
		});
		expect(cross.status).toBe(403);
	});

	it("answers not-found for another team, and never leaks the key into an error", async () => {
		const missing = await readKeys(ownerCookie, "team-missing");
		expect(missing.status).toBe(404);
		const body = await missing.text();
		expect(body).not.toMatch(/[0-9a-f]{32}/);
	});
});
