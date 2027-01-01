/**
 * Status boards (AGT-363): the limits a post must fit, a hostile title, an unknown state,
 * two posts at once, and who may read and remove. The endpoint's own share — bearer keys,
 * the body's byte budget — is in the worker tests of the app.
 */

import { describe, expect, it } from "vitest";
import type { MemberProfile } from "../src";
import { freshWorkspace } from "./client";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};

const member: MemberProfile = {
	id: "user-member",
	name: "Mara Member",
	email: "mara@example.com",
	image: null,
	role: "member",
};

function board(over: Record<string, unknown> = {}) {
	return {
		title: "Nightly import",
		asOf: Date.now(),
		sections: [
			{
				title: "Steps",
				rows: [{ state: "ok", title: "Read the feed" }],
			},
		],
		...over,
	};
}

async function setup() {
	const workspace = freshWorkspace();
	await workspace.syncMember(owner);
	await workspace.syncMember(member);
	return workspace;
}

describe("putStatusBoard", () => {
	it("retains supported languages, rejects unknown values and accepts legacy boards", async () => {
		const workspace = await setup();
		for (const lang of ["en", "tr"]) {
			expect((await workspace.putStatusBoard("news", board({ lang, sections: [] }))).status).toBe(
				200,
			);
			expect((await workspace.readStatusBoards(owner))?.[0]).toMatchObject({ lang, sections: [] });
		}
		expect((await workspace.putStatusBoard("news", board({ lang: "fr" }))).status).toBe(400);
		expect((await workspace.readStatusBoards(owner))?.[0]?.lang).toBe("tr");
		expect((await workspace.putStatusBoard("news", board())).status).toBe(200);
		expect((await workspace.readStatusBoards(owner))?.[0]).not.toHaveProperty("lang");
	});
	it("writes a board whole and replaces it whole", async () => {
		const workspace = await setup();
		expect((await workspace.putStatusBoard("nightly", board())).status).toBe(200);
		expect(
			(await workspace.putStatusBoard("nightly", board({ title: "Nightly import, second" })))
				.status,
		).toBe(200);
		const boards = await workspace.readStatusBoards(owner);
		expect(boards).toHaveLength(1);
		expect(boards?.[0]?.title).toBe("Nightly import, second");
	});

	it("refuses a body outside the shape: an unknown state", async () => {
		const workspace = await setup();
		const bad = board();
		(bad.sections[0]!.rows[0] as { state: string }).state = "burning";
		expect((await workspace.putStatusBoard("nightly", bad)).status).toBe(400);
		expect(await workspace.readStatusBoards(owner)).toEqual([]);
	});

	it("refuses a title beyond the limit, even a hostile one of astral letters", async () => {
		const workspace = await setup();
		const long = "😀".repeat(121);
		expect(await workspace.putStatusBoard("nightly", board({ title: long })).status).toBe(400);
		// A title at the limit in the letters of any alphabet is fine.
		const at = "ı".repeat(120);
		expect(await workspace.putStatusBoard("nightly", board({ title: at })).status).toBe(200);
	});

	it("refuses a ninth board, whatever order the posts arrive in", async () => {
		const workspace = await setup();
		for (let n = 0; n < 8; n++) {
			expect((await workspace.putStatusBoard(`board-${n}`, board())).status).toBe(200);
		}
		expect((await workspace.putStatusBoard("board-8", board())).status).toBe(409);
		// Replacing one of the eight still works at the limit.
		expect((await workspace.putStatusBoard("board-0", board())).status).toBe(200);
	});

	it("two posts at once end as one whole board or the other, never a mix", async () => {
		const workspace = await setup();
		const first = board({
			title: "First",
			sections: [{ title: "A", rows: [{ state: "ok", title: "a" }] }],
		});
		const second = board({
			title: "Second",
			sections: [{ title: "B", rows: [{ state: "attention", title: "b" }] }],
		});
		await Promise.all([
			workspace.putStatusBoard("nightly", first),
			workspace.putStatusBoard("nightly", second),
		]);
		const boards = await workspace.readStatusBoards(owner);
		expect(boards).toHaveLength(1);
		const winner = boards![0]!;
		expect(winner.sections).toHaveLength(1);
		if (winner.title === "First") {
			expect(winner.sections[0]!.title).toBe("A");
		} else {
			expect(winner.title).toBe("Second");
			expect(winner.sections[0]!.title).toBe("B");
		}
	});

	it("keeps more than six sections and more than forty rows out", async () => {
		const workspace = await setup();
		const sections = Array.from({ length: 7 }, (_, n) => ({
			title: `S${n}`,
			rows: [{ state: "ok", title: "r" }],
		}));
		expect((await workspace.putStatusBoard("nightly", board({ sections }))).status).toBe(400);
		const rows = Array.from({ length: 41 }, (_, n) => ({ state: "ok", title: `r${n}` }));
		expect(
			(await workspace.putStatusBoard("nightly", board({ sections: [{ title: "S", rows }] })))
				.status,
		).toBe(400);
	});

	it("refuses a link that is not https", async () => {
		const workspace = await setup();
		const bad = board();
		(bad.sections[0]!.rows[0] as { href?: string }).href = "http://example.com/x";
		expect((await workspace.putStatusBoard("nightly", bad)).status).toBe(400);
		(bad.sections[0]!.rows[0] as { href?: string }).href = "javascript:alert(1)";
		expect((await workspace.putStatusBoard("nightly", bad)).status).toBe(400);
	});

	it("answers an old board with its own asOf, so the reader can say it may be old", async () => {
		const workspace = await setup();
		const asOf = Date.now() - 45 * 60_000;
		await workspace.putStatusBoard("nightly", board({ asOf }));
		const boards = await workspace.readStatusBoards(owner);
		expect(boards?.[0]?.asOf).toBe(asOf);
	});
});

describe("readStatusBoards", () => {
	it("reads nothing for a non-member", async () => {
		const workspace = await setup();
		await workspace.putStatusBoard("nightly", board());
		const stranger: MemberProfile = { ...member, id: "user-stranger" };
		expect(await workspace.readStatusBoards(stranger)).toBeNull();
		expect((await workspace.readStatusBoards(member))?.length).toBe(1);
	});
});

describe("removeStatusBoard", () => {
	it("removes for an admin and refuses a plain member", async () => {
		const workspace = await setup();
		await workspace.putStatusBoard("nightly", board());
		expect(await workspace.removeStatusBoard(member, "nightly")).toBe(false);
		expect((await workspace.readStatusBoards(owner))?.length).toBe(1);
		expect(await workspace.removeStatusBoard(owner, "nightly")).toBe(true);
		expect((await workspace.readStatusBoards(owner))?.length).toBe(0);
	});
});

describe("the moments of a board", () => {
	it.each([1e300, -1, 1.5])("refuses %s, which is no moment a date can hold", async (time) => {
		const workspace = await setup();
		expect(await workspace.putStatusBoard("nightly", { ...board(), asOf: time })).toEqual({
			status: 400,
		});
	});
});

describe("restoreStatusBoards", () => {
	it("restores what an export carried, dropping what fails the shape, admins only", async () => {
		const workspace = await setup();
		const good = { key: "nightly", ...board({ lang: "tr" }) };
		const bad = { key: "bad", title: "x" };
		const named = { key: "not a key/../x", ...board() };
		const answer = await workspace.restoreStatusBoards(owner, [good, bad, named]);
		expect(answer).toEqual({ restored: 1, dropped: 2 });
		expect((await workspace.readStatusBoards(owner))?.map((b) => b.key)).toEqual(["nightly"]);
		expect((await workspace.readStatusBoards(owner))?.[0]?.lang).toBe("tr");
		// A plain member restores nothing.
		const refuse = await workspace.restoreStatusBoards(member, [good]);
		expect(refuse.restored).toBe(0);
	});
});
