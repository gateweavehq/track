import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { MutationInput, Snapshot } from "@gateweave/track-protocol";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { exportSourceFrom, issuesToCsv, workspaceToJson } from "../../../apps/web/src/lib/export";
import { readCsvImport } from "../../../apps/web/src/lib/import/csv";
import { readJsonImport } from "../../../apps/web/src/lib/import/json";
import { importTargetFrom, planImport, runImport } from "../../../apps/web/src/lib/import/plan";
import { Replica } from "../../sync-client/src/store";
import type { MemberProfile, WorkspaceLink } from "../src";
import * as schema from "../src/db/schema";
import { freshWorkspace, type Workspace } from "./client";

// The browser lib used by the portable code narrows crypto.randomUUID to a template literal;
// the Worker test helpers accept arbitrary synthetic ids too.
declare global {
	interface Crypto {
		randomUUID(): string;
	}
}

const owner: MemberProfile = {
	id: "portable-owner",
	name: "Owner",
	email: "owner@example.test",
	image: null,
	role: "owner",
};
const link: WorkspaceLink = {
	id: "portable-workspace",
	slug: "portable",
	origin: "https://track.test",
};
const secret = "PROTECTED_SENTINEL_TRK207";
const commentSecret = "PROTECTED_COMMENT_TRK207";
const hookUrl = "https://hooks.test/portable-boundary";

async function mutate(workspace: Workspace, mutation: MutationInput) {
	const result = await workspace.mutate(owner, "portable-test", crypto.randomUUID(), mutation);
	if (!result.ok) throw new Error(`${result.reason}: ${result.message}`);
	return result.version;
}

function replicaState(snapshot: Snapshot) {
	const replica = new Replica(owner.id);
	replica.reset(snapshot);
	return replica.getState();
}

afterEach(() => vi.restoreAllMocks());

it("keeps protected feedback outside portable files, imports, and Watcher deliveries", async () => {
	const received: string[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		if (request.url.startsWith(`${hookUrl}/`)) received.push(await request.text());
		return new Response(null, { status: 204 });
	});
	const workspace = freshWorkspace();
	await workspace.syncMember(owner);
	await mutate(workspace, {
		name: "team.create",
		args: { id: "portable-team", key: "PRT", name: "Portable" },
	});
	const created = await workspace.manageSource(owner.id, {
		kind: "create",
		input: {
			teamId: "portable-team",
			name: "Forms",
			product: "other",
			linkOrigins: ["https://forms.test"],
			lowestSeverity: "low",
			closeWhenCleared: false,
		},
	});
	if (!created.ok) throw new Error(created.message);
	const grant = await workspace.manageSource(owner.id, {
		kind: "grantFeedback",
		id: created.value.id,
		input: { teamId: "portable-team", title: secret },
	});
	if (!grant.ok || !grant.value.feedbackGeneration) throw new Error("No feedback grant");
	for (const deliveryId of ["active", "archived"]) {
		const filed = await workspace.sourceEvent(
			created.value.id,
			"synthetic-key",
			JSON.stringify({
				kind: "feedback",
				generation: grant.value.feedbackGeneration,
				deliveryId,
				sentAt: new Date().toISOString(),
				choice: "Confusing",
				note: secret,
			}),
			link.origin,
		);
		expect(filed.status).toBe(200);
	}
	await mutate(workspace, {
		name: "issue.create",
		args: { id: "ordinary", teamId: "portable-team", title: "Ordinary control", sortOrder: "a0" },
	});
	const first = await workspace.snapshot(owner);
	const protectedRows = first.issues.filter((issue) => issue.outboundExcluded);
	expect(protectedRows).toHaveLength(2);
	const archivedId = protectedRows[1]?.id;
	const activeId = protectedRows[0]?.id;
	if (!archivedId || !activeId) throw new Error("Missing protected feedback");
	await mutate(workspace, {
		name: "comment.create",
		args: { id: "private-comment", issueId: activeId, body: commentSecret },
	});
	await mutate(workspace, {
		name: "relation.create",
		args: {
			id: "private-relation",
			type: "related",
			issueId: "ordinary",
			relatedIssueId: activeId,
		},
	});
	await mutate(workspace, { name: "issue.accept", args: { id: archivedId } });
	await mutate(workspace, {
		name: "issue.update",
		args: { id: archivedId, baseVersion: 0, patch: { status: "done" } },
	});
	await mutate(workspace, { name: "issue.archive", args: { id: archivedId, archived: true } });

	const snapshot = await workspace.snapshot(owner);
	const archive = await workspace.archivedIssuesPage(owner, { teamId: null });
	if (!archive.ok) throw new Error(archive.message);
	expect(snapshot.issues.find((issue) => issue.id === activeId)).toMatchObject({
		outboundExcluded: true,
		archivedAt: null,
	});
	expect(archive.value.issues).toMatchObject([{ id: archivedId, outboundExcluded: true }]);
	expect(archive.value.next).toBeNull();
	expect(snapshot.comments).toMatchObject([{ issueId: activeId, body: commentSecret }]);
	expect(snapshot.relations).toMatchObject([{ issueId: "ordinary", relatedIssueId: activeId }]);
	const source = {
		...exportSourceFrom(replicaState(snapshot), { slug: "portable", name: "Portable" }),
		archived: archive.value,
	};
	for (const [format, file, read] of [
		["json", workspaceToJson(source), (text: string) => readJsonImport(text).source],
		["csv", issuesToCsv(source), (text: string) => readCsvImport(text).source],
	] as const) {
		expect(file, format).toContain("Ordinary control");
		expect(file, format).not.toContain(secret);
		expect(file, format).not.toContain(commentSecret);
		expect(file, format).not.toContain(activeId);
		expect(file, format).not.toContain(archivedId);
		expect(file, format).not.toContain("private-relation");
		const imported = freshWorkspace();
		await imported.syncMember(owner);
		await mutate(imported, {
			name: "team.create",
			args: { id: "portable-team", key: "PRT", name: "Portable" },
		});
		const hook = await imported.createWebhook(owner, link, {
			url: `${hookUrl}/${format}`,
			events: ["issue.created", "issue.updated", "comment.created", "relation.created"],
			teamId: null,
			agentId: null,
		});
		if (!hook.ok) throw new Error(hook.message);
		const deliveryStart = received.length;
		const parsed = read(file);
		expect(parsed.issues).toHaveLength(1);
		const target = importTargetFrom(replicaState(await imported.snapshot(owner)));
		const plan = await planImport(parsed, target, "portable-team");
		expect(plan.issues).toBe(1);
		const result = await runImport(
			(mutation) => mutate(imported, mutation),
			plan.mutations,
			() => {},
			undefined,
			1,
		);
		expect(result.failed).toEqual([]);
		const restored = await imported.snapshot(owner);
		expect(restored.issues.map((issue) => issue.title)).toEqual(["Ordinary control"]);
		expect(restored.comments).toEqual([]);
		expect(restored.relations).toEqual([]);
		const ordinary = restored.issues[0];
		if (!ordinary) throw new Error("Missing ordinary import control");
		await mutate(imported, {
			name: "issue.update",
			args: { id: ordinary.id, baseVersion: 0, patch: { title: `Ordinary delivered (${format})` } },
		});
		await vi.waitFor(
			async () => {
				await runDurableObjectAlarm(imported);
				expect(received.slice(deliveryStart).join("\n")).toContain(
					`Ordinary delivered (${format})`,
				);
			},
			{ timeout: 5000 },
		);
		const staged = await runInDurableObject(imported, (_, state) =>
			drizzle(state.storage, { schema })
				.select({ payload: schema.webhookDeliveries.payload })
				.from(schema.webhookDeliveries)
				.all(),
		);
		const bodies = JSON.stringify(staged) + received.slice(deliveryStart).join("\n");
		for (const protectedText of [secret, commentSecret, activeId, archivedId, "private-relation"]) {
			expect(bodies, format).not.toContain(protectedText);
		}
	}
});
