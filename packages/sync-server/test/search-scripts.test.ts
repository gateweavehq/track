import { expect, it } from "vitest";
import type { MemberProfile } from "../src";
import { freshWorkspace } from "./client";

const owner: MemberProfile = {
	id: "owner",
	name: "Owner",
	email: "owner@example.com",
	image: null,
	role: "owner",
};

async function setup() {
	const workspace = freshWorkspace();
	await workspace.syncMember(owner);
	const create = async (id: string, title: string, description?: string) => {
		const result = await workspace.mutate(owner, `client-${owner.id}`, `create-${id}`, {
			name: "issue.create",
			args: {
				id,
				teamId: "team-1",
				title,
				description: description ?? null,
				sortOrder: "a0",
				priority: 3,
			},
		});
		if (!result.ok) throw new Error(`create refused: ${result.message}`);
	};
	const team = await workspace.mutate(owner, `client-${owner.id}`, "create-team", {
		name: "team.create",
		args: { id: "team-1", key: "ENG", name: "Engineering" },
	});
	if (!team.ok) throw new Error("team refused");
	return { workspace, create };
}

it("finds a Chinese word inside a longer run", async () => {
	const { workspace, create } = await setup();
	await create("issue-zh", "修复登录页面的问题");
	await create("issue-en", "Tidy the board");
	expect((await workspace.issues({ text: "登录", limit: 10 })).map((row) => row.id)).toEqual([
		"issue-zh",
	]);
	// Prefix semantics are not enough for these scripts: the word does not start the run.
	expect((await workspace.issues({ text: "页面", limit: 10 })).map((row) => row.id)).toEqual([
		"issue-zh",
	]);
});

it("finds a Thai word inside a longer run, in a description and in a comment", async () => {
	const { workspace, create } = await setup();
	await create("issue-th", "ทำหน้าแรกให้เร็วขึ้น", "รายละเอียดของงานที่ต้องทำในสัปดาห์นี้");
	expect((await workspace.issues({ text: "สัปดาห์", limit: 10 })).map((row) => row.id)).toEqual([
		"issue-th",
	]);
	const commented = await workspace.mutate(owner, `client-${owner.id}`, "comment-1", {
		name: "comment.create",
		args: { id: "comment-1", issueId: "issue-th", body: "เสร็จแล้วครับ" },
	});
	if (!commented.ok) throw new Error("comment refused");
	expect((await workspace.issues({ text: "เสร็จแล้ว", limit: 10 })).map((row) => row.id)).toEqual([
		"issue-th",
	]);
});

it("keeps Latin words on the prefix index even in a mixed query's absence", async () => {
	const { workspace, create } = await setup();
	await create("issue-lat", "rebuild the search");
	// The fallback scans only when a run-script word is present.
	expect((await workspace.issues({ text: "build", limit: 10 })).map((row) => row.id)).toEqual([]);
	expect((await workspace.issues({ text: "reb", limit: 10 })).map((row) => row.id)).toEqual([
		"issue-lat",
	]);
});

it("finds the other words of a mixed query as any search does", async () => {
	const { workspace, create } = await setup();
	await create("issue-1", "修复登录页面 rebuild Çiçek");
	await create("issue-2", "登录 only");
	await create("issue-3", "登录 footmbar");
	const found = async (text: string) =>
		(await workspace.issues({ text, limit: 10 })).map((row) => row.id);
	expect(await found("ENG-1 登录")).toEqual(["issue-1"]);
	expect(await found("登录 cicek")).toEqual(["issue-1"]);
	expect(await found("reb 登录")).toEqual(["issue-1"]);
	expect(await found("build 登录")).toEqual([]);
	expect(await found("foo™bar")).toEqual(["issue-3"]);
	expect(await found("登录 foo™bar")).toEqual(["issue-3"]);
});
