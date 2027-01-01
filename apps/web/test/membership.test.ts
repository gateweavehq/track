import { CloseCode, PING, PONG } from "@gateweave/track-protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startTrack } from "./track-worker";

// Leaving a workspace (TRK-66): Better Auth deletes the member row without the hook that removing
// a member calls, and the workspace's Durable Object must still hear of it, so the person's open
// sockets close and the replica stops showing them as a member.

const origin = "https://track.test";

let track: Awaited<ReturnType<typeof startTrack>>;

beforeAll(async () => {
	track = await startTrack(origin);
});

afterAll(async () => {
	await track?.dispose();
});

function authApi(path: string, init: { client: string; cookie: string; body: object }) {
	return track.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			origin,
			"cf-connecting-ip": init.client,
			"content-type": "application/json",
			cookie: init.cookie,
		},
		body: JSON.stringify(init.body),
	});
}

async function signUp(client: string, name: string, email: string) {
	const response = await track.fetch(`${origin}/api/auth/sign-up/email`, {
		method: "POST",
		headers: { origin, "cf-connecting-ip": client, "content-type": "application/json" },
		body: JSON.stringify({ name, email, password: "a-long-test-password" }),
	});
	expect(response.status).toBe(200);
	const { user } = (await response.json()) as { user: { id: string } };
	const cookie = response.headers
		.getSetCookie()
		.map((each) => each.split(";")[0])
		.join("; ");
	return { id: user.id, cookie };
}

/** Makes someone a member without the invitation flow, which other tests cover. */
async function addMember(organizationId: string, userId: string) {
	await track.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
		)
		.bind(crypto.randomUUID(), organizationId, userId, Date.now())
		.run();
}

/** Opens a sync socket as a signed-in browser would, and notes how it closes. */
async function openSocket(slug: string, cookie: string) {
	const { status, ws } = await track.socket(`${origin}/api/sync/${slug}/socket`, {
		origin,
		cookie,
	});
	expect(status).toBe(101);
	if (!ws) throw new Error("No socket");
	const closed: { code?: number } = {};
	ws.addEventListener("close", (event) => {
		closed.code = event.code;
	});
	// A ping answered means the socket reaches the workspace's object.
	const pong = new Promise((resolve) => ws.addEventListener("message", resolve, { once: true }));
	ws.send(PING);
	expect(((await pong) as MessageEvent).data).toBe(PONG);
	return closed;
}

describe("leaving a workspace", () => {
	it("closes the person's sockets and removes them from the workspace's replica", async () => {
		const client = "203.0.113.120";
		const owner = await signUp(client, "Olu Owner", "olu@leave.test");
		const created = await authApi("/organization/create", {
			client,
			cookie: owner.cookie,
			body: { name: "Leavers", slug: "leavers" },
		});
		const { id: workspaceId } = (await created.json()) as { id: string };
		const lee = await signUp(client, "Lee Leaver", "lee@leave.test");
		await addMember(workspaceId, lee.id);

		const socket = await openSocket("leavers", lee.cookie);
		// The socket made Lee an active member of the replica.
		expect((await track.directory(workspaceId)).members).toContainEqual(
			expect.objectContaining({ id: lee.id, removedAt: null }),
		);

		const left = await authApi("/organization/leave", {
			client,
			cookie: lee.cookie,
			body: { organizationId: workspaceId },
		});
		expect(left.status).toBe(200);

		expect((await track.directory(workspaceId)).members).toContainEqual(
			expect.objectContaining({ id: lee.id, removedAt: expect.any(Number) }),
		);
		await vi.waitFor(() => expect(socket.code).toBe(CloseCode.Forbidden), { timeout: 5_000 });
		// The owner, who stayed, is untouched.
		expect((await track.directory(workspaceId)).members).toContainEqual(
			expect.objectContaining({ id: owner.id, removedAt: null }),
		);
	});

	it("tells the workspace nothing when leaving is refused", async () => {
		const client = "203.0.113.121";
		const sole = await signUp(client, "Sole Owner", "sole@leave.test");
		const created = await authApi("/organization/create", {
			client,
			cookie: sole.cookie,
			body: { name: "Solo", slug: "solo" },
		});
		const { id: workspaceId } = (await created.json()) as { id: string };
		const socket = await openSocket("solo", sole.cookie);

		// The only owner cannot leave.
		const left = await authApi("/organization/leave", {
			client,
			cookie: sole.cookie,
			body: { organizationId: workspaceId },
		});
		expect(left.status).toBe(400);
		expect(socket.code).toBeUndefined();
		expect((await track.directory(workspaceId)).members).toContainEqual(
			expect.objectContaining({ id: sole.id, removedAt: null }),
		);
	});
});

describe("when the workspace cannot be told", () => {
	/** A workspace with its owner, one who stays and one who goes, all known to its object. */
	async function staffed(client: string, slug: string) {
		const owner = await signUp(client, "Olu Owner", `olu@${slug}.test`);
		const created = await authApi("/organization/create", {
			client,
			cookie: owner.cookie,
			body: { name: slug, slug },
		});
		const { id: workspaceId } = (await created.json()) as { id: string };
		const bob = await signUp(client, "Bob", `bob@${slug}.test`);
		const kim = await signUp(client, "Kim", `kim@${slug}.test`);
		for (const person of [bob, kim]) {
			await addMember(workspaceId, person.id);
			await openSocket(slug, person.cookie);
		}
		const remove = async (email: string) => {
			const removed = await authApi("/organization/remove-member", {
				client,
				cookie: owner.cookie,
				body: { memberIdOrEmail: email, organizationId: workspaceId },
			});
			expect(removed.status).toBe(200);
		};
		return { owner, workspaceId, bob, kim, remove };
	}

	const removedAt = async (workspaceId: string, userId: string) => {
		const members = (await track.directory(workspaceId)).members as {
			id: string;
			removedAt: number | null;
		}[];
		return members.find((member) => member.id === userId)?.removedAt;
	};

	const notes = async () =>
		(await track.db.prepare("SELECT name FROM job_run WHERE name LIKE 'membership:%'").all())
			.results;

	it("repeats a removal in the daily run until the workspace has it", async () => {
		const { owner, workspaceId, bob, kim, remove } = await staffed("203.0.113.122", "paused");
		await track.rpc(workspaceId, "moveOut", "test", "eu");
		await remove("bob@paused.test");
		expect(await removedAt(workspaceId, bob.id)).toBeNull();

		// Still paused: the run fails its step and keeps the note.
		await track.runScheduled();
		expect(await notes()).toHaveLength(1);

		await track.rpc(workspaceId, "moveThaw", "test");
		await track.runScheduled();
		expect(await removedAt(workspaceId, bob.id)).toEqual(expect.any(Number));
		expect(await notes()).toEqual([]);
		for (const stayed of [owner, kim]) {
			expect(await removedAt(workspaceId, stayed.id)).toBeNull();
		}
	});

	it("keeps someone who has joined again since", async () => {
		const { workspaceId, bob, remove } = await staffed("203.0.113.123", "returned");
		await track.rpc(workspaceId, "moveOut", "test", "eu");
		await remove("bob@returned.test");
		await addMember(workspaceId, bob.id);
		await track.rpc(workspaceId, "moveThaw", "test");
		await track.runScheduled();
		expect(await removedAt(workspaceId, bob.id)).toBeNull();
		expect(await notes()).toEqual([]);
	});

	it("lets someone back in whose return the workspace never heard of", async () => {
		const { workspaceId, bob, kim, remove } = await staffed("203.0.113.124", "unheard");
		await remove("bob@unheard.test");
		await remove("kim@unheard.test");
		expect(await removedAt(workspaceId, bob.id)).toEqual(expect.any(Number));
		// Written to the database alone, as when the push that follows a join fails.
		await addMember(workspaceId, bob.id);
		await addMember(workspaceId, kim.id);

		await openSocket("unheard", bob.cookie);
		expect(await removedAt(workspaceId, bob.id)).toBeNull();

		const snapshot = await track.fetch(`${origin}/api/sync/unheard/snapshot`, {
			headers: { cookie: kim.cookie },
		});
		expect(snapshot.status).toBe(200);
		expect(await removedAt(workspaceId, kim.id)).toBeNull();
	});
});

describe("an invitation and the person who sent it", () => {
	const invited = async (workspaceId: string) =>
		(
			await track.db
				.prepare("SELECT email, status FROM invitation WHERE organization_id = ? ORDER BY email")
				.bind(workspaceId)
				.all<{ email: string; status: string }>()
		).results;

	/** A workspace with its owner and an admin, and an invitation from each. */
	async function inviting(client: string, slug: string) {
		const owner = await signUp(client, "Olu Owner", `olu@${slug}.test`);
		const created = await authApi("/organization/create", {
			client,
			cookie: owner.cookie,
			body: { name: slug, slug },
		});
		const { id: workspaceId } = (await created.json()) as { id: string };
		const ada = await signUp(client, "Ada Admin", `ada@${slug}.test`);
		await addMember(workspaceId, ada.id);
		const as = (person: { cookie: string }, path: string, body: object) =>
			authApi(path, { client, cookie: person.cookie, body });
		const { id: memberId } = (await track.db
			.prepare("SELECT id FROM member WHERE organization_id = ? AND user_id = ?")
			.bind(workspaceId, ada.id)
			.first<{ id: string }>()) as { id: string };
		const setRole = async (role: string) => {
			const changed = await as(owner, "/organization/update-member-role", {
				memberId,
				role,
				organizationId: workspaceId,
			});
			expect(changed.status).toBe(200);
		};
		await setRole("admin");
		const invite = async (person: { cookie: string }, email: string, role = "member") => {
			const sent = await as(person, "/organization/invite-member", {
				email,
				role,
				organizationId: workspaceId,
				resend: true,
			});
			expect(sent.status).toBe(200);
			return ((await sent.json()) as { id: string }).id;
		};
		const fromAda = await invite(ada, `a@${slug}.test`);
		const fromOwner = await invite(owner, `b@${slug}.test`);
		const accept = async (email: string, invitationId: string) => {
			const guest = await signUp(client.replace("203.0.113", "198.51.100"), "Guest", email);
			// As the link emailed on sign-up would.
			await track.db
				.prepare("UPDATE user SET email_verified = 1 WHERE id = ?")
				.bind(guest.id)
				.run();
			return as(guest, "/organization/accept-invitation", { invitationId });
		};
		return { owner, ada, workspaceId, as, setRole, invite, accept, fromAda, fromOwner };
	}

	it.each([
		["is removed", "gone-removed", "203.0.113.130"],
		["leaves", "gone-left", "203.0.113.131"],
		["becomes a member", "gone-demoted", "203.0.113.132"],
	])("ends when the person %s, and the others stay", async (_, slug, client) => {
		const at = await inviting(client, slug);
		const { owner, ada, workspaceId: organizationId } = at;
		if (slug === "gone-demoted") await at.setRole("member");
		else if (slug === "gone-left") await at.as(ada, "/organization/leave", { organizationId });
		else {
			await at.as(owner, "/organization/remove-member", {
				memberIdOrEmail: `ada@${slug}.test`,
				organizationId,
			});
		}
		expect(await invited(organizationId)).toEqual([
			{ email: `a@${slug}.test`, status: "canceled" },
			{ email: `b@${slug}.test`, status: "pending" },
		]);

		const page = await track.fetch(`${origin}/invite/${at.fromAda}`);
		expect(await page.text()).toContain("can no longer invite people to this workspace");
		const refused = await at.accept(`a@${slug}.test`, at.fromAda);
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ code: "INVITER_CANNOT_INVITE" });
		expect((await at.accept(`b@${slug}.test`, at.fromOwner)).status).toBe(200);
	});

	it("to be an owner ends when its sender is no longer one", async () => {
		const { ada, workspaceId, setRole, invite } = await inviting("203.0.113.151", "stepped-down");
		await setRole("owner");
		await invite(ada, "c@stepped-down.test", "owner");
		await setRole("admin");
		expect(await invited(workspaceId)).toEqual([
			{ email: "a@stepped-down.test", status: "pending" },
			{ email: "b@stepped-down.test", status: "pending" },
			{ email: "c@stepped-down.test", status: "canceled" },
		]);
	});

	it("does not count while its sender may not invite, and is made anew by someone who may", async () => {
		const { owner, ada, workspaceId, invite, accept, fromAda } = await inviting(
			"203.0.113.150",
			"renewed",
		);
		// Left pending, as one sent before invitations ended with their sender.
		await track.db
			.prepare("UPDATE member SET role = 'member' WHERE organization_id = ? AND user_id = ?")
			.bind(workspaceId, ada.id)
			.run();
		const page = await track.fetch(`${origin}/invite/${fromAda}`);
		expect(await page.text()).toContain("can no longer invite people to this workspace");

		const renewed = await invite(owner, "a@renewed.test");
		expect(renewed).not.toBe(fromAda);
		expect((await accept("a@renewed.test", renewed)).status).toBe(200);
	});
});
