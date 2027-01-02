/**
 * The status-board endpoint (AGT-363): bearer key admission, the byte budget, a body that is
 * not a board, and the board's way to the overview. The board's own limits live in the
 * sync-server tests.
 */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startTrack } from "./track-worker";

const origin = "https://track.test";
const slug = "board-workspace";
const owner = {
	id: "owner",
	name: "Owner",
	role: "owner",
	email: "owner@test.invalid",
	image: null,
};
const secret = `gwb_${randomBytes(32).toString("base64url")}`;

function url(key: string) {
	return `${origin}/api/v1/status-boards/${key}`;
}

const post = {
	title: "Nightly import",
	asOf: Date.now(),
	sections: [{ title: "Steps", rows: [{ state: "ok", title: "Read the feed" }] }],
};

let track: Awaited<ReturnType<typeof startTrack>>;
beforeAll(async () => {
	track = await startTrack(origin, { isolates: 1 });
	await track.db
		.prepare("INSERT INTO organization (id,name,slug,created_at) VALUES (?,?,?,?)")
		.bind(slug, slug, slug, 0)
		.run();
	expect(
		(
			await track.mutate(slug, owner, {
				name: "team.create",
				args: { id: "team-test", name: "Engineering", key: "ENG" },
			})
		).ok,
	).toBe(true);
	await track.db
		.prepare("INSERT INTO status_key (id,organization_id,hash,start,created_at) VALUES (?,?,?,?,?)")
		.bind("key-1", slug, createHash("sha256").update(secret).digest("hex"), secret.slice(0, 12), 0)
		.run();
});
afterAll(async () => {
	await track?.dispose();
});

function send(board: string, body: string | null, key: string | null = secret) {
	return track.fetch(url(board), {
		method: "POST",
		headers: {
			...(key && { authorization: `Bearer ${key}` }),
			"cf-connecting-ip": "192.0.2.10",
			"content-type": "application/json",
		},
		body: body ?? "",
	});
}

it("posts and replaces a board with a good key", async () => {
	const first = await send("nightly", JSON.stringify(post));
	expect(first.status).toBe(200);
	const again = await send("nightly", JSON.stringify({ ...post, title: "Nightly import, second" }));
	expect(again.status).toBe(200);
	const boards = await track.rpc<{ key: string; title: string }[] | null>(
		slug,
		"readStatusBoards",
		owner,
	);
	expect(boards?.map((b) => b.title)).toEqual(["Nightly import, second"]);
});

it("refuses every other method, a missing key and a wrong one, as not found", async () => {
	expect((await track.fetch(url("nightly"), { method: "GET" })).status).toBe(405);
	expect((await send("nightly", JSON.stringify(post), null)).status).toBe(404);
	const wrong = `gwb_${randomBytes(32).toString("base64url")}`;
	expect((await send("nightly", JSON.stringify(post), wrong)).status).toBe(404);
});

it("refuses a body that is not JSON, or not a board", async () => {
	expect((await send("nightly", "not json")).status).toBe(400);
	expect((await send("nightly", JSON.stringify({ title: "x" }))).status).toBe(400);
	// An unknown state is a bad board, not a crash.
	const bad = JSON.parse(JSON.stringify(post));
	bad.sections[0].rows[0].state = "burning";
	expect((await send("nightly", JSON.stringify(bad))).status).toBe(400);
});

it("refuses a body past the byte budget before reading it", async () => {
	const huge = JSON.stringify({ ...post, title: "x".repeat(70 * 1024) });
	// Refused while Node would still be uploading it, which breaks the connection for this request
	// or the next one (write EPIPE). fetchLarge hands the Worker the same bytes inside workerd.
	const answer = await track.fetchLarge(url("nightly"), {
		method: "POST",
		headers: {
			authorization: `Bearer ${secret}`,
			"cf-connecting-ip": "192.0.2.10",
			"content-type": "application/json",
		},
		body: huge,
	});
	expect(answer.status).toBe(413);
});

it("a removed key no longer posts", async () => {
	await track.db.prepare("DELETE FROM status_key WHERE id = ?").bind("key-1").run();
	expect((await send("nightly", JSON.stringify(post))).status).toBe(404);
});
