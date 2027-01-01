import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startTrack } from "./track-worker";

// Two presses at once against the built Worker: the database keeps one invitation and one member,
// and the other request gets a clear answer and never a 500.

const origin = "https://track.test";
const PASSWORD = "a-long-test-password";
const ROUNDS = 8;

let track: Awaited<ReturnType<typeof startTrack>>;

beforeAll(async () => {
	// Two copies of the Worker, as isolates in production are: the two requests of a test then
	// read before either has written, which one copy alone does not always do.
	track = await startTrack(origin, { isolates: 2 });
});

afterAll(async () => {
	await track?.dispose();
});

let clients = 0;
const newClient = () => `198.51.${Math.floor(++clients / 250)}.${(clients % 250) + 1}`;

function api(path: string, init: { cookie?: string; body: object; isolate?: number }) {
	const { cookie, body, isolate = 0 } = init;
	return track.fetchIn(isolate, `${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			origin,
			"cf-connecting-ip": newClient(),
			"content-type": "application/json",
			...(cookie && { cookie }),
		},
		body: JSON.stringify(body),
	});
}

let people = 0;

/** Someone whose address is proven, so that their invitations are mailed and they can accept. */
async function newPerson() {
	const email = `twice-${++people}@example.com`;
	const response = await api("/sign-up/email", {
		body: { name: "Ada", email, password: PASSWORD },
	});
	expect(response.status).toBe(200);
	const { user } = (await response.json()) as { user: { id: string } };
	await track.db.prepare("UPDATE user SET email_verified = 1 WHERE id = ?").bind(user.id).run();
	const signedIn = await api("/sign-in/email", { body: { email, password: PASSWORD } });
	expect(signedIn.status).toBe(200);
	const cookie = signedIn.headers
		.getSetCookie()
		.map((each) => each.split(";")[0])
		.join("; ");
	return { email, cookie, userId: user.id };
}

let slugs = 0;

async function newWorkspace() {
	const owner = await newPerson();
	const response = await api("/organization/create", {
		cookie: owner.cookie,
		body: { name: "Acme", slug: `twice-${++slugs}` },
	});
	expect(response.status).toBe(200);
	const { id } = (await response.json()) as { id: string };
	const invite = (email: string, isolate = 0) =>
		api("/organization/invite-member", {
			isolate,
			cookie: owner.cookie,
			body: { organizationId: id, email, role: "member" },
		});
	return { id, owner, invite };
}

async function count(sql: string, ...values: unknown[]) {
	const row = await track.db
		.prepare(`SELECT count(*) AS n FROM ${sql}`)
		.bind(...values)
		.first<{ n: number }>();
	return row?.n;
}

const mailsTo = async (address: string) =>
	(await track.emails()).filter((sent) => sent.to === address);

async function answers(responses: Response[]) {
	const all = await Promise.all(
		responses.map(async (response) => ({
			status: response.status,
			body: (await response.json()) as Record<string, unknown>,
		})),
	);
	return all.sort((a, b) => a.status - b.status);
}

/**
 * The other request of two at once, made certain: its row lands after this one has read and
 * before it writes. The two requests of a real pair only sometimes meet like that in a test.
 */
async function overtaken(table: string, insert: string, run: () => Promise<Response>) {
	await track.db
		.prepare(
			`CREATE TRIGGER overtaken BEFORE INSERT ON ${table} WHEN new.id <> 'twin' BEGIN ${insert}; END`,
		)
		.run();
	try {
		return await run();
	} finally {
		await track.db.prepare("DROP TRIGGER overtaken").run();
	}
}

const pendingFor = (email: string) =>
	count("invitation WHERE email = ? AND status = 'pending'", email);

describe("two at once", () => {
	it("makes one invitation and sends one mail", async () => {
		const { invite } = await newWorkspace();
		for (let round = 0; round < ROUNDS; round++) {
			const email = `guest-${round}@example.com`;
			const both = await answers(
				await Promise.all([invite(email, 0), invite(email.toUpperCase(), 1)]),
			);
			expect(both[0]?.status).toBe(200);
			expect([400, 409]).toContain(both[1]?.status);
			expect(both[1]?.body.message).toMatch(/invit/i);
			expect(await pendingFor(email)).toBe(1);
			await vi.waitFor(async () => expect(await mailsTo(email)).toHaveLength(1));
		}
	});

	it("refuses the invitation that lost the race, and mails nothing for it", async () => {
		const { invite } = await newWorkspace();
		const email = "overtaken@example.com";
		const lost = await overtaken(
			"invitation",
			"INSERT INTO invitation (id, organization_id, email, status, expires_at, inviter_id) VALUES ('twin', new.organization_id, new.email, 'pending', new.expires_at, new.inviter_id)",
			() => invite(email),
		);
		expect(lost.status).toBe(409);
		expect(await lost.json()).toMatchObject({ code: "INVITATION_ALREADY_PENDING" });
		expect(await mailsTo(email)).toHaveLength(0);
	});

	it("invites again once an invitation has run out", async () => {
		const { invite } = await newWorkspace();
		const email = "late@example.com";
		expect((await invite(email)).status).toBe(200);
		await track.db
			.prepare("UPDATE invitation SET expires_at = 1 WHERE email = ?")
			.bind(email)
			.run();
		expect((await invite(email)).status).toBe(200);
		expect(await pendingFor(email)).toBe(1);
		expect(await count("invitation WHERE email = ? AND status = 'canceled'", email)).toBe(1);
	});

	it("makes one member of an invitation accepted twice", async () => {
		const { id, invite } = await newWorkspace();
		for (let round = 0; round < ROUNDS; round++) {
			const guest = await newPerson();
			const invited = await invite(guest.email);
			expect(invited.status).toBe(200);
			const invitationId = ((await invited.json()) as { id: string }).id;
			const accept = (isolate: number) =>
				api("/organization/accept-invitation", {
					isolate,
					cookie: guest.cookie,
					body: { invitationId },
				});
			const both = await answers(await Promise.all([accept(0), accept(1)]));
			expect(both[0]?.status).toBe(200);
			expect(both[1]?.status).toBeLessThan(500);
			expect(
				await count("member WHERE organization_id = ? AND user_id = ?", id, guest.userId),
			).toBe(1);
		}
	});

	it("answers a second membership as already a member", async () => {
		const { id, invite } = await newWorkspace();
		const guest = await newPerson();
		const invited = await invite(guest.email);
		const invitationId = ((await invited.json()) as { id: string }).id;
		const lost = await overtaken(
			"member",
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('twin', new.organization_id, new.user_id, new.role, new.created_at)",
			() =>
				api("/organization/accept-invitation", { cookie: guest.cookie, body: { invitationId } }),
		);
		expect(lost.status).toBe(409);
		expect(await lost.json()).toMatchObject({
			code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION",
		});
		expect(await count("member WHERE organization_id = ? AND user_id = ?", id, guest.userId)).toBe(
			0,
		);
	});
});

describe("a server that already holds twins", () => {
	it("keeps one of each and then refuses another", async () => {
		const sql = readFileSync(
			new URL("../migrations/0024_one_of_each.sql", import.meta.url),
			"utf8",
		);
		const run = (statement: string) => track.db.prepare(statement).run();
		const { id, owner } = await newWorkspace();
		const [plain, boss] = [await newPerson(), await newPerson()];
		// Back to the schema before the migration, with the twins it could hold.
		await run("DROP INDEX invitation_pending_unique");
		await run("DROP INDEX member_organization_user_unique");
		await run("DROP TRIGGER invitation_expired_makes_way");
		for (const [name, expires] of [
			["soon", 4102444800000],
			["late", 4102444900000],
		] as const) {
			await run(
				`INSERT INTO invitation (id, organization_id, email, status, expires_at, inviter_id) VALUES ('${name}', '${id}', 'twin@example.com', 'pending', ${expires}, '${owner.userId}')`,
			);
		}
		const join = (name: string, userId: string, role: string) =>
			run(
				`INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('${name}', '${id}', '${userId}', '${role}', 1)`,
			);
		await join("plain-first", plain.userId, "member");
		await join("plain-second", plain.userId, "member");
		await join("boss-member", boss.userId, "member");
		await join("boss-admin", boss.userId, "admin");
		await join("boss-owner", boss.userId, "admin,owner");
		await join("owner-again", owner.userId, "owner");

		for (const statement of sql.split("--> statement-breakpoint")) await run(statement);

		const ids = async (query: string) =>
			(await track.db.prepare(query).all<{ id: string }>()).results.map((row) => row.id);
		const rowsOf = (userId: string) =>
			ids(`SELECT id FROM member WHERE organization_id = '${id}' AND user_id = '${userId}'`);
		expect(await rowsOf(plain.userId)).toEqual(["plain-first"]);
		expect(await rowsOf(boss.userId)).toEqual(["boss-owner"]);
		const [kept, ...others] = await rowsOf(owner.userId);
		expect(kept).not.toBe("owner-again");
		expect(others).toEqual([]);
		for (const [status, expected] of [
			["pending", "late"],
			["canceled", "soon"],
		]) {
			expect(
				await ids(
					`SELECT id FROM invitation WHERE email = 'twin@example.com' AND status = '${status}'`,
				),
			).toEqual([expected]);
		}
		await expect(join("plain-third", plain.userId, "member")).rejects.toThrow("UNIQUE");
	});
});
