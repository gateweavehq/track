import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
	FEEDBACK_ACTOR_ID,
	FEEDBACK_RECEIPT_DAYS,
	type MutationInput,
	type ServerMessage,
	type SourceRestore,
	type SourceSettings,
} from "@gateweave/track-protocol";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";
import type { MemberProfile, SourceEventResult } from "../src";
import * as schema from "../src/db/schema";
import { freshWorkspace, TestClient, whole } from "./client";

const owner: MemberProfile = {
	id: "owner",
	name: "Owner",
	role: "owner",
	email: "owner@example.com",
	image: null,
};
const workspaceUrl = "https://track.example.com/test";

function answer(response: SourceEventResult) {
	if (response.status !== 200) throw new Error(`Got ${response.status}`);
	return response.answer;
}

function dbOf(storage: DurableObjectStorage) {
	return drizzle(storage, { schema });
}

async function setup() {
	const ws = freshWorkspace();
	await ws.syncMember(owner);
	const mutate = (mutation: MutationInput) =>
		ws.mutate(owner, "browser", crypto.randomUUID(), mutation);
	expect(
		(await mutate({ name: "team.create", args: { id: "team", key: "ENG", name: "Engineering" } }))
			.ok,
	).toBe(true);
	const input: SourceSettings = {
		teamId: "team",
		name: "Forms",
		product: "other",
		linkOrigins: ["https://forms.test"],
		lowestSeverity: "low",
		closeWhenCleared: false,
	};
	const made = await ws.manageSource(owner.id, { kind: "create", input });
	if (!made.ok) throw new Error(made.message);
	const sourceId = made.value.id;
	const granted = await ws.manageSource(owner.id, {
		kind: "grantFeedback",
		id: sourceId,
		input: { teamId: "team", title: "Product feedback" },
	});
	expect(granted.ok).toBe(true);
	if (!granted.ok || !granted.value.feedbackGeneration) throw new Error("No grant generation");
	const generation = granted.value.feedbackGeneration;
	const send = (
		fields: Record<string, unknown> = {},
		grant = generation,
		deliveryId = "delivery-1",
	) =>
		ws.sourceEvent(
			sourceId,
			"key-1",
			JSON.stringify({
				kind: "feedback",
				generation: grant,
				deliveryId,
				sentAt: new Date().toISOString(),
				choice: "Confusing",
				note: "A note with @owner and https://example.test/a?x=1",
				product: "track",
				version: "1.2.3",
				route: "form",
				plan: "cloud",
				...fields,
			}),
			workspaceUrl,
		);
	return { ws, mutate, sourceId, generation, send };
}

describe("feedback intake grants", () => {
	it("files one privacy-marked intake request and a minimal receipt", async () => {
		const { ws, mutate, send, generation } = await setup();
		const response = answer(await send());
		expect(response).toMatchObject({ filed: true, issue: { key: "ENG-1" } });
		const issues = (await ws.snapshot(owner)).issues;
		expect(issues).toHaveLength(1);
		const issue = whole(issues[0]);
		expect(issue).toMatchObject({
			teamId: "team",
			title: "Product feedback",
			creatorId: FEEDBACK_ACTOR_ID,
			intake: true,
		});
		expect(issue.description).toContain("Choice: Confusing");
		expect(issue.description).toContain(`${String.raw`\@`}\u200bowner`);
		expect(issue.description).toContain(`https\u200b${String.raw`\:\/\/example\.test\/a\?x\=1`}`);
		const proof = await runInDurableObject(ws, (_, state) => {
			const db = dbOf(state.storage);
			return {
				excluded: db.select().from(schema.outboundExcludedIssues).all(),
				receipts: db.select().from(schema.feedbackReceipts).all(),
			};
		});
		expect(proof.excluded).toEqual([{ issueId: issue.id }]);
		expect(proof.receipts).toHaveLength(1);
		expect(proof.receipts[0]).toMatchObject({
			generation,
			deliveryId: "delivery-1",
			issueId: issue.id,
		});
		expect(proof.receipts[0]?.projectionHash).toMatch(/^[0-9a-f]{64}$/);
		expect(JSON.stringify(proof.receipts[0])).not.toContain("A note with");
		expect(await ws.flowsReviewIssue(issue.id)).toBeNull();
		expect((await mutate({ name: "issue.accept", args: { id: issue.id } })).ok).toBe(true);
		expect((await ws.issue(issue.id))?.intake).toBe(false);
		expect(await ws.flowsReviewIssue(issue.id)).toBeNull();
	});

	it("reuses the receipt for concurrent exact retries and refuses a changed projection", async () => {
		const { ws, send } = await setup();
		const [first, second] = await Promise.all([send(), send()]);
		expect(answer(first).issue?.key).toBe("ENG-1");
		expect(answer(second).issue?.key).toBe("ENG-1");
		expect((await ws.snapshot(owner)).issues).toHaveLength(1);
		expect(await send({ note: "different" })).toEqual({ status: 400 });
		expect((await ws.snapshot(owner)).issues).toHaveLength(1);
		const count = await runInDurableObject(
			ws,
			(_, state) => dbOf(state.storage).select().from(schema.feedbackReceipts).all().length,
		);
		expect(count).toBe(1);
	});

	it("keeps generic keys without a grant, revoked generations and old generations out", async () => {
		const { ws, sourceId, generation, send } = await setup();
		const input: SourceSettings = {
			teamId: "team",
			name: "Guard",
			product: "guard",
			linkOrigins: ["https://guard.test"],
			lowestSeverity: "low",
			closeWhenCleared: false,
		};
		const made = await ws.manageSource(owner.id, { kind: "create", input });
		if (!made.ok) throw new Error(made.message);
		expect(
			await ws.sourceEvent(
				made.value.id,
				"key-1",
				JSON.stringify({
					kind: "feedback",
					generation,
					deliveryId: "other-source",
					sentAt: new Date().toISOString(),
					choice: "Confusing",
				}),
				workspaceUrl,
			),
		).toEqual({ status: 404 });
		expect((await ws.manageSource(owner.id, { kind: "revokeFeedback", id: sourceId })).ok).toBe(
			true,
		);
		expect(await send()).toEqual({ status: 404 });
		expect((await ws.snapshot(owner)).issues).toHaveLength(0);
		expect(
			(
				await ws.manageSource(owner.id, {
					kind: "grantFeedback",
					id: sourceId,
					input: { teamId: "team", title: "Product feedback" },
				})
			).ok,
		).toBe(true);
		expect(await send()).toEqual({ status: 404 });
		const active = await runInDurableObject(ws, (_, state) =>
			dbOf(state.storage)
				.select()
				.from(schema.feedbackGrants)
				.where(eq(schema.feedbackGrants.sourceId, sourceId))
				.all()
				.find((grant) => grant.revokedAt === null),
		);
		expect(active?.generation).not.toBe(generation);
		expect(answer(await send({}, active?.generation, "delivery-2")).filed).toBe(true);
	});

	it("does not take routing or extra respondent fields from submitted fields", async () => {
		const { ws, send } = await setup();
		expect(
			await send({
				teamId: "missing",
				requester: "person@example.com",
				responseId: "response-secret",
			}),
		).toEqual({ status: 400 });
		expect((await ws.snapshot(owner)).issues).toHaveLength(0);
	});

	it("refuses a grant to a missing team and retains only the receipt after removal", async () => {
		const { ws, mutate, sourceId, send } = await setup();
		const bad = await ws.manageSource(owner.id, {
			kind: "grantFeedback",
			id: sourceId,
			input: { teamId: "missing", title: "Nowhere" },
		});
		expect(bad.ok).toBe(false);
		expect(answer(await send()).filed).toBe(true);
		const issue = (await ws.snapshot(owner)).issues[0];
		if (!issue) throw new Error("No feedback issue");
		expect((await mutate({ name: "issue.delete", args: { id: issue.id } })).ok).toBe(true);
		const prepared = await ws.manageSource(owner.id, { kind: "prepareRemoval", id: sourceId });
		if (!prepared.ok) throw new Error(prepared.message);
		expect(
			(
				await ws.manageSource(owner.id, {
					kind: "finishRemoval",
					id: sourceId,
					generation: prepared.value.generation,
				})
			).ok,
		).toBe(true);
		const receipt = await runInDurableObject(ws, (_, state) =>
			dbOf(state.storage).select().from(schema.feedbackReceipts).all(),
		);
		expect(receipt).toHaveLength(1);
		expect(receipt[0]).toMatchObject({ deliveryId: "delivery-1", issueId: issue.id });
	});

	it("returns the generation only across the authorized admin surface", async () => {
		const { ws, sourceId, generation, send } = await setup();
		const listed = await ws.sourcesForAdmin(owner.id);
		if (!listed.ok) throw new Error(listed.message);
		expect(listed.value.find((source) => source.id === sourceId)?.feedbackGeneration).toBe(
			generation,
		);

		const member: MemberProfile = {
			id: "member",
			name: "Member",
			role: "member",
			email: "member@example.com",
			image: null,
		};
		await ws.syncMember(member);
		expect(
			await ws.manageSource(member.id, {
				kind: "grantFeedback",
				id: sourceId,
				input: { teamId: "team", title: "Denied" },
			}),
		).toMatchObject({ ok: false, reason: "forbidden" });
		expect(await ws.sourcesForAdmin(member.id)).toMatchObject({
			ok: false,
			reason: "forbidden",
		});

		const response = answer(await send({}, generation, "delivery-admin"));
		expect(response.filed).toBe(true);
		expect(JSON.stringify(response)).not.toContain(generation);
	});

	it("broadcasts the first filing's ops through the final version", async () => {
		const { ws, send } = await setup();
		const client = await TestClient.live(ws, owner);
		const sent = send({}, undefined, "delivery-version");
		const delta = await client.take(
			(message): message is Extract<ServerMessage, { type: "delta" }> =>
				message.type === "delta" && message.ops.some((op) => op.entity === "issue"),
		);
		answer(await sent);
		expect(delta.ops.map((op) => op.entity)).toEqual(["issue", "source"]);
		expect(delta.to).toBe(Math.max(...delta.ops.map((op) => op.version)));
		expect(delta.ops.map((op) => op.version)).toEqual(
			Array.from({ length: delta.ops.length }, (_, index) => delta.from + index),
		);
		client.close();
	});

	it("keeps receipt expiry frozen to the envelope send time", async () => {
		const { ws, send } = await setup();
		const day = 24 * 60 * 60 * 1000;
		const sentAt = Date.now() - 6 * day;
		const fields = { sentAt: new Date(sentAt).toISOString() };
		answer(await send(fields, undefined, "delivery-frozen"));
		const before = await runInDurableObject(ws, (_, state) =>
			dbOf(state.storage).select().from(schema.feedbackReceipts).all(),
		);
		expect(before).toHaveLength(1);
		expect(before[0]?.expiresAt).toBe(sentAt + FEEDBACK_RECEIPT_DAYS * day);
		expect(before[0]?.expiresAt).toBeLessThan(Date.now() + 8 * day);

		answer(await send(fields, undefined, "delivery-frozen"));
		const after = await runInDurableObject(ws, (_, state) =>
			dbOf(state.storage).select().from(schema.feedbackReceipts).all(),
		);
		expect(after).toHaveLength(1);
		expect(after[0]?.expiresAt).toBe(before[0]?.expiresAt);
	});

	it("prunes expired receipts during idle compaction and keeps current deliveries replayable", async () => {
		const { ws, generation, send } = await setup();
		const fields = { sentAt: new Date().toISOString() };
		expect(answer(await send(fields, generation, "delivery-expired")).filed).toBe(true);
		const current = answer(await send(fields, generation, "delivery-current"));
		expect(current.issue?.key).toBe("ENG-2");
		const { issues, version } = await ws.snapshot(owner);
		expect(issues).toHaveLength(2);
		expect(issues.map((issue) => whole(issue).intake)).toEqual([true, true]);

		const receipts = () =>
			runInDurableObject(ws, (_, state) =>
				dbOf(state.storage).select().from(schema.feedbackReceipts).all(),
			);
		const before = await receipts();
		expect(before).toHaveLength(2);
		const retained = before.filter((receipt) => receipt.deliveryId === "delivery-current");
		expect(retained).toHaveLength(1);
		await runInDurableObject(ws, (_, state) => {
			dbOf(state.storage)
				.update(schema.feedbackReceipts)
				.set({ expiresAt: Date.now() })
				.where(eq(schema.feedbackReceipts.deliveryId, "delivery-expired"))
				.run();
		});

		expect(await runDurableObjectAlarm(ws)).toBe(true);
		expect(await receipts()).toEqual(retained);
		expect(await ws.snapshot(owner)).toMatchObject({ issues, version });

		// Make the next scheduled compaction due without waiting six hours.
		await runInDurableObject(ws, (_, state) => {
			dbOf(state.storage).delete(schema.meta).where(eq(schema.meta.key, "compaction_due")).run();
		});
		expect(await runDurableObjectAlarm(ws)).toBe(true);
		expect(await receipts()).toEqual(retained);
		expect(await ws.snapshot(owner)).toMatchObject({ issues, version });

		expect(answer(await send(fields, generation, "delivery-current"))).toEqual(current);
		expect((await ws.snapshot(owner)).issues).toEqual(issues);
	});

	it("fences feedback authority across real removal and deterministic restore", async () => {
		const ws = freshWorkspace();
		await ws.syncMember(owner);
		expect(
			(
				await ws.mutate(owner, "browser", crypto.randomUUID(), {
					name: "team.create",
					args: { id: "team", key: "ENG", name: "Engineering" },
				})
			).ok,
		).toBe(true);
		const sourceId = `import-${"a".repeat(32)}`;
		const input: SourceRestore = {
			exportedAt: new Date().toISOString(),
			source: {
				id: sourceId,
				teamId: "team",
				name: "Imported forms",
				product: "other",
				linkOrigins: ["https://forms.test"],
				lowestSeverity: "low",
				closeWhenCleared: false,
				assigneeId: null,
			},
			signals: [],
		};
		const restore = async () => {
			const restored = await ws.restoreSource(owner.id, input);
			if (!restored.ok) throw new Error(restored.message);
			expect(restored.value.restored).toBe(1);
		};
		const freshKey = async () => {
			const checked = await ws.manageSource(owner.id, { kind: "checkKey", id: sourceId });
			if (!checked.ok || !checked.value.keyId) throw new Error("No restored key id");
			return checked.value.keyId;
		};
		const unpause = async () => {
			expect(
				(await ws.manageSource(owner.id, { kind: "pause", id: sourceId, paused: false })).ok,
			).toBe(true);
		};
		const feedback = (generation: string, keyId: string, deliveryId: string) =>
			ws.sourceEvent(
				sourceId,
				keyId,
				JSON.stringify({
					kind: "feedback",
					generation,
					deliveryId,
					sentAt: new Date().toISOString(),
					choice: "Confusing",
				}),
				workspaceUrl,
			);

		await restore();
		const firstKey = await freshKey();
		await unpause();
		const granted = await ws.manageSource(owner.id, {
			kind: "grantFeedback",
			id: sourceId,
			input: { teamId: "team", title: "Product feedback" },
		});
		if (!granted.ok || !granted.value.feedbackGeneration) throw new Error("No grant generation");
		answer(await feedback(granted.value.feedbackGeneration, firstKey, "delivery-removed"));

		const prepared = await ws.manageSource(owner.id, { kind: "prepareRemoval", id: sourceId });
		if (!prepared.ok) throw new Error(prepared.message);
		expect(
			(
				await ws.manageSource(owner.id, {
					kind: "finishRemoval",
					id: sourceId,
					generation: prepared.value.generation,
				})
			).ok,
		).toBe(true);
		const removed = await runInDurableObject(ws, (_, state) => {
			const db = dbOf(state.storage);
			return {
				receipts: db.select().from(schema.feedbackReceipts).all(),
				grants: db.select().from(schema.feedbackGrants).all(),
			};
		});
		expect(removed.receipts).toHaveLength(1);
		expect(removed.grants).toHaveLength(1);
		expect(removed.grants[0]?.revokedAt).not.toBeNull();

		await restore();
		const secondKey = await freshKey();
		expect(secondKey).not.toBe(firstKey);
		await unpause();
		expect(
			await feedback(granted.value.feedbackGeneration, secondKey, "delivery-restored"),
		).toEqual({ status: 404 });
		const alert = await ws.sourceEvent(
			sourceId,
			secondKey,
			JSON.stringify({
				key: "build",
				state: "open",
				title: "Build failed",
				severity: "high",
				sentAt: new Date().toISOString(),
			}),
			workspaceUrl,
		);
		expect(alert.status).toBe(200);
		expect(
			(
				await ws.manageSource(owner.id, {
					kind: "grantFeedback",
					id: sourceId,
					input: { teamId: "team", title: "Restored feedback" },
				})
			).ok,
		).toBe(true);
	});

	it("preserves internal intake notification, indexing and ordinary alert behavior", async () => {
		const { ws, mutate, send, sourceId } = await setup();
		expect(
			(await mutate({ name: "team.followIntake", args: { teamId: "team", following: true } })).ok,
		).toBe(true);
		const response = answer(await send());
		const snapshot = await ws.snapshot(owner);
		expect(snapshot.issues).toHaveLength(1);
		expect(snapshot.inbox.some((item) => item.issueId === snapshot.issues[0]?.id)).toBe(true);
		expect(response.issue?.url).toContain("/issue/ENG-1");
		const alert = await ws.sourceEvent(
			sourceId,
			"key-1",
			JSON.stringify({
				key: "build",
				state: "open",
				title: "Build failed",
				severity: "high",
				sentAt: new Date().toISOString(),
			}),
			workspaceUrl,
		);
		expect(alert).toEqual({ status: 404 });
	});
});
