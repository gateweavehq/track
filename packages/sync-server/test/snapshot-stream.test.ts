import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { isActiveIssue, type Snapshot } from "@gateweave/track-protocol";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { expect, it, vi } from "vitest";
import type { MemberProfile } from "../src";
import * as schema from "../src/db/schema";
import {
	activeMember,
	pruneSnapshotCaptures,
	readSnapshotResponse,
	SNAPSHOT_IDLE_MS,
	snapshotCaptureStats,
} from "../src/state";
import { freshWorkspace } from "./client";

const owner: MemberProfile = {
	id: "owner",
	name: "Owner",
	email: "owner@example.com",
	image: null,
	role: "owner",
};
const other: MemberProfile = { ...owner, id: "other", name: "Other", role: "member" };
const smallChunk = 512;

async function filled() {
	const workspace = freshWorkspace();
	await workspace.syncMember(owner);
	const team = await workspace.mutate(owner, "test", crypto.randomUUID(), {
		name: "team.create",
		args: { id: "team", key: "ENG", name: "Engineering" },
	});
	if (!team.ok) throw new Error(team.message);
	for (let i = 0; i < 6; i++) {
		const issue = await workspace.mutate(owner, "test", crypto.randomUUID(), {
			name: "issue.create",
			args: { id: `issue-${i}`, teamId: "team", title: `Issue ${i}`, sortOrder: `a${i}` },
		});
		if (!issue.ok) throw new Error(issue.message);
	}
	return workspace;
}

it("streams every snapshot section with the same projection and order as the stored snapshot", async () => {
	const workspace = await filled();
	await workspace.syncMember(other);
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		state.storage.sql.exec("update issues set archived_at = 10 where id = ?", "issue-1");
		db.insert(schema.sources)
			.values({
				id: "source",
				name: "Synthetic",
				product: "other",
				teamId: "team",
				assigneeId: null,
				lowestSeverity: "low",
				closeWhenCleared: false,
				linkOrigins: [],
			})
			.run();
		for (let i = 0; i < 5; i++)
			db.insert(schema.signals)
				.values({
					id: `signal-${i}`,
					sourceId: "source",
					key: `key-${i}`,
					severity: "low",
					state: "open",
					firstAt: i,
					changedAt: i,
					lastSentAt: i,
				})
				.run();
		db.insert(schema.comments)
			.values({
				id: "z-comment",
				issueId: "issue-0",
				authorId: owner.id,
				body: "Inserted before comment",
				createdAt: 1,
				updatedAt: 1,
			})
			.run();
		db.insert(schema.comments)
			.values({
				id: "comment",
				issueId: "issue-0",
				authorId: owner.id,
				body: "Synthetic comment",
				createdAt: 1,
				updatedAt: 1,
			})
			.run();
		db.insert(schema.comments)
			.values({
				id: "archived-comment",
				issueId: "issue-1",
				authorId: owner.id,
				body: "Archived comment",
				createdAt: 2,
				updatedAt: 2,
			})
			.run();
		db.insert(schema.subscriptions)
			.values({
				id: "private",
				issueId: "issue-0",
				memberId: owner.id,
				subscribed: true,
				updatedAt: 1,
			})
			.run();
		db.insert(schema.pullRequests)
			.values([
				{
					id: "active-pr",
					repository: "repo",
					number: 1,
					title: "Linked",
					url: "https://example.com/1",
					state: "open",
					branch: "one",
					author: null,
					issueIds: ["issue-0"],
					closingIssueIds: [],
					createdAt: 1,
					updatedAt: 1,
				},
				{
					id: "archived-pr",
					repository: "repo",
					number: 3,
					title: "Archived",
					url: "https://example.com/3",
					state: "open",
					branch: "three",
					author: null,
					issueIds: ["issue-1"],
					closingIssueIds: [],
					createdAt: 2,
					updatedAt: 2,
				},
				{
					id: "orphan-pr",
					repository: "repo",
					number: 2,
					title: "Orphan",
					url: "https://example.com/2",
					state: "open",
					branch: "two",
					author: null,
					issueIds: ["missing"],
					closingIssueIds: [],
					createdAt: 2,
					updatedAt: 2,
				},
			])
			.run();
	});
	const expected = await workspace.snapshot(owner);
	expect(expected.signals).toHaveLength(5);
	expect(expected.comments.map((row) => row.id)).toEqual(["comment", "z-comment"]);
	expect(expected.pullRequests.map((row) => row.id)).toEqual(["active-pr"]);
	expect(expected.subscriptions.map((row) => row.id)).toContain("private");
	const response = await workspace.snapshotResponse(owner, smallChunk);
	expect(response.headers.get("Cache-Control")).toBe("no-store");
	expect(await response.json()).toEqual(expected);
	const scoped = await workspace.snapshot(other);
	expect(scoped.subscriptions).toEqual([]);
	expect(await (await workspace.snapshotResponse(other, smallChunk)).json()).toEqual(scoped);
});

it("keeps a captured body and version fixed across later writes", async () => {
	const workspace = await filled();
	const expected = await workspace.snapshot(owner);
	const response = await workspace.snapshotResponse(owner, smallChunk, 128);
	const reader = response.body?.getReader();
	if (!reader) throw new Error("Missing stream");
	const first = await reader.read();
	expect(first.done).toBe(false);
	expect(first.value?.byteLength).toBe(smallChunk);
	expect(first.value?.byteLength).toBeLessThan(JSON.stringify(expected).length);
	const change = await workspace.mutate(owner, "test", crypto.randomUUID(), {
		name: "issue.create",
		args: { id: "later", teamId: "team", title: "Later", sortOrder: "z" },
	});
	if (!change.ok) throw new Error(change.message);
	const chunks = [first.value];
	for (;;) {
		const next = await reader.read();
		if (next.done) break;
		chunks.push(next.value);
	}
	const body = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
	expect(chunks.length).toBeGreaterThan(1);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	expect(JSON.parse(new TextDecoder().decode(body))).toEqual(expected);
	const fresh = (await (await workspace.snapshotResponse(owner, smallChunk)).json()) as Snapshot;
	expect(fresh.version).toBeGreaterThan(expected.version);
	expect(fresh.issues.some((issue) => issue.id === "later")).toBe(true);
});

it("spills bounded chunks and deletes them on EOF, cancel, and expiry", async () => {
	const workspace = await filled();
	const stats = () =>
		runInDurableObject(workspace, (_, state) => snapshotCaptureStats(state.storage));
	const response = await workspace.snapshotResponse(owner, smallChunk, 128);
	expect((await stats()).count).toBe(1);
	expect((await stats()).bytes).toBeGreaterThan(128);
	await runInDurableObject(workspace, (_, state) => {
		const chunks = [...state.storage.kv.list<Uint8Array>({ prefix: "snapshot.chunk." })];
		expect(chunks.length).toBeGreaterThan(1);
		for (const [, value] of chunks) {
			expect(value.byteLength).toBeLessThanOrEqual(smallChunk);
		}
	});
	expect(await response.json()).toEqual(await workspace.snapshot(owner));
	expect(await stats()).toEqual({ count: 0, bytes: 0 });
	const cancelled = (await workspace.snapshotResponse(owner, smallChunk, 128)).body?.getReader();
	if (!cancelled) throw new Error("Missing stream");
	await cancelled.read();
	await cancelled.cancel();
	expect(await stats()).toEqual({ count: 0, bytes: 0 });
	const abandoned = await workspace.snapshotResponse(owner, smallChunk, 128);
	expect((await stats()).count).toBe(1);
	await runInDurableObject(workspace, (_, state) => {
		for (const [key, value] of state.storage.kv.list({ prefix: "snapshot.meta." })) {
			state.storage.kv.put(key, { ...(value as object), until: Date.now() - 1 });
		}
		pruneSnapshotCaptures(state.storage, Date.now());
	});
	expect(await stats()).toEqual({ count: 0, bytes: 0 });
	await abandoned.body?.cancel();
});

it("limits a member's spills while allowing other members and small captures", async () => {
	const workspace = await filled();
	await workspace.syncMember(other);
	const first = await workspace.snapshotResponse(owner, smallChunk, 128);
	const second = await workspace.snapshotResponse(owner, smallChunk, 128);
	expect(second.status).toBe(503);
	expect(second.headers.get("Retry-After")).toBe("5");
	const small = await workspace.snapshotResponse(owner);
	expect(small.status).toBe(200);
	expect(await small.json()).toEqual(await workspace.snapshot(owner));
	const independent = await workspace.snapshotResponse(other, smallChunk, 128);
	expect(independent.status).toBe(200);
	expect(await independent.json()).toEqual(await workspace.snapshot(other));
	await first.body?.cancel();
	const available = await workspace.snapshotResponse(owner, smallChunk, 128);
	expect(available.status).toBe(200);
	await available.body?.cancel();
});

it("reaps unexpired orphaned captures when the workspace instance restarts", async () => {
	const workspace = await filled();
	await runInDurableObject(workspace, (_, state) => {
		state.storage.kv.put("snapshot.meta.orphan", {
			memberId: owner.id,
			until: Date.now() + SNAPSHOT_IDLE_MS,
			chunks: 1,
			bytes: 1,
		});
		state.storage.kv.put("snapshot.chunk.orphan.0", new Uint8Array([1]));
	});
	await expect(
		runInDurableObject(workspace, (_, state) => state.abort("Restart the test workspace")),
	).rejects.toThrow();
	const restarted = env.WORKSPACE.get(workspace.id);
	const response = await restarted.snapshotResponse(owner, smallChunk, 128);
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual(await restarted.snapshot(owner));
	const stats = await runInDurableObject(restarted, (_, state) =>
		snapshotCaptureStats(state.storage),
	);
	expect(stats).toEqual({ count: 0, bytes: 0 });
});

it("keeps a progressing stream open beyond its original idle deadline", async () => {
	const workspace = await filled();
	const expected = await workspace.snapshot(owner);
	await runInDurableObject(workspace, async (_, state) => {
		const db = drizzle(state.storage, { schema });
		let now = Date.now();
		const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
		try {
			const capture = readSnapshotResponse(
				state.storage,
				db,
				owner.id,
				() => true,
				() => {},
				smallChunk,
				128,
			);
			const deadline = capture.until;
			const reader = capture.response.body?.getReader();
			if (!reader) throw new Error("Missing stream");
			const decoder = new TextDecoder();
			let body = "";
			for (;;) {
				now += SNAPSHOT_IDLE_MS / 2;
				pruneSnapshotCaptures(state.storage, now);
				const next = await reader.read();
				if (next.done) break;
				body += decoder.decode(next.value, { stream: true });
			}
			expect(now).toBeGreaterThan(deadline);
			expect(JSON.parse(body + decoder.decode())).toEqual(expected);
			expect(snapshotCaptureStats(state.storage)).toEqual({ count: 0, bytes: 0 });
		} finally {
			clock.mockRestore();
		}
	});
});

it("splits a normal large text field below the storage value limit", async () => {
	const workspace = await filled();
	const description = "x".repeat(90_000);
	await runInDurableObject(workspace, (_, state) => {
		state.storage.sql.exec(
			"update issues set description = ? where id = ?",
			description,
			"issue-0",
		);
	});
	const response = await workspace.snapshotResponse(owner, undefined, 128);
	const stored = await runInDurableObject(workspace, (_, state) => {
		const chunks = [...state.storage.kv.list<Uint8Array>({ prefix: "snapshot.chunk." })];
		return chunks.map(([, value]) => value.byteLength);
	});
	expect(stored.length).toBeGreaterThan(1);
	expect(Math.max(...stored)).toBeLessThanOrEqual(64 * 1024);
	const snapshot = (await response.json()) as Snapshot;
	const issue = snapshot.issues.find((row) => row.id === "issue-0");
	expect(issue && isActiveIssue(issue) && issue.description).toBe(description);
});

it("stops a local stream pull after actual membership removal", async () => {
	const workspace = await filled();
	await runInDurableObject(workspace, async (_, state) => {
		const db = drizzle(state.storage, { schema });
		const { response } = readSnapshotResponse(
			state.storage,
			db,
			owner.id,
			() => !!activeMember(db, owner.id),
			() => {},
			smallChunk,
			128,
		);
		const reader = response.body?.getReader();
		if (!reader) throw new Error("Missing stream");
		expect((await reader.read()).done).toBe(false);
		state.storage.sql.exec("update members set removed_at = 1 where user_id = ?", owner.id);
		await expect(reader.read()).rejects.toThrow("Workspace access revoked");
		expect(snapshotCaptureStats(state.storage)).toEqual({ count: 0, bytes: 0 });
	});
});

it("cancels a partial read without holding storage open", async () => {
	const workspace = await filled();
	const reader = (await workspace.snapshotResponse(owner, smallChunk)).body?.getReader();
	if (!reader) throw new Error("Missing stream");
	expect((await reader.read()).done).toBe(false);
	await reader.cancel();
	const change = await workspace.mutate(owner, "test", crypto.randomUUID(), {
		name: "issue.create",
		args: { id: "after-cancel", teamId: "team", title: "After cancel", sortOrder: "z" },
	});
	if (!change.ok) throw new Error(change.message);
	expect(await (await workspace.snapshotResponse(owner, smallChunk)).json()).toEqual(
		await workspace.snapshot(owner),
	);
});

it("clears a spilled capture when the workspace moves away", async () => {
	const workspace = await filled();
	const response = await workspace.snapshotResponse(owner, smallChunk, 128);
	const reader = response.body?.getReader();
	if (!reader) throw new Error("Missing stream");
	expect((await reader.read()).done).toBe(false);

	const move = await workspace.moveOut("test-move", "eu");
	expect(move.frozen).toBe(true);
	await workspace.moveSeal("test-move");

	const stored = await runInDurableObject(workspace, (_, state) => ({
		captures: snapshotCaptureStats(state.storage).count,
		chunks: [...state.storage.kv.list({ prefix: "snapshot.chunk.", limit: 1 })].length,
	}));
	expect(stored).toEqual({ captures: 0, chunks: 0 });
	expect((await workspace.snapshotResponse(owner)).status).toBe(503);
	await expect(
		(async () => {
			for (;;) {
				if ((await reader.read()).done) return;
			}
		})(),
	).rejects.toThrow();
});
