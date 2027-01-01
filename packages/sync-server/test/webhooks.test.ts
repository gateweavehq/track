import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
	addDays,
	dayIn,
	MAX_WEBHOOKS_PER_WORKSPACE,
	type MutationInput,
	startOfDay,
	type WebhookDelivery,
	type WebhookInput,
	type WebhookPayload,
} from "@gateweave/track-protocol";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { Webhook as Verifier } from "standardwebhooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemberProfile, WebhookResult, WorkspaceLink } from "../src";
import { advanceCycles } from "../src/cycles";
import * as schema from "../src/db/schema";
import { fromBase64, sealedKeyId, toBase64, webhookSealer } from "../src/webhook-secrets";
import {
	claimDue,
	MAX_WEBHOOK_SENDS_PER_HOUR,
	pruneDeliveries,
	RETRY_DELAYS_MS,
} from "../src/webhooks";
import { freshWorkspace, holdAlarm, type Workspace } from "./client";
import { webhookSecretSettings } from "./worker";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const triage: MemberProfile = {
	...owner,
	id: "agent-triage",
	name: "Triage",
	email: "triage@agents.invalid",
	role: "agent",
};

const link: WorkspaceLink = { id: "ws-acme", slug: "acme", origin: "https://track.test" };
/**
 * Each test's receivers live under a path of their own. A workspace from an earlier test can
 * still send a retry from its alarm after that test ends; the receiver then answers it without
 * recording it, so no test sees a delivery it did not cause.
 */
let run = 0;
const hookUrl = (name = "track") => `https://hooks.test/run-${run}/${name}`;
let HOOK_URL = hookUrl();

beforeEach(() => {
	run += 1;
	HOOK_URL = hookUrl();
});

interface Received {
	url: string;
	headers: Record<string, string>;
	body: string;
}

afterEach(() => {
	vi.restoreAllMocks();
});

/**
 * Stands in for every receiver. Deliveries come from the Durable Object, in this isolate. It
 * takes a moment to answer, as a real one does, so sends overlap the way they do in production.
 */
function receiver(status: (count: number) => number = () => 204): Received[] {
	const received: Received[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		await new Promise((resolve) => setTimeout(resolve, 20));
		if (!request.url.startsWith(hookUrl(""))) return new Response(null, { status: 204 });
		received.push({
			url: request.url,
			headers: Object.fromEntries(request.headers),
			body: await request.text(),
		});
		return new Response(null, { status: status(received.length) });
	});
	return received;
}

function ok<T>(result: WebhookResult<T>): T {
	if (!result.ok) throw new Error(`${result.reason}: ${result.message}`);
	return result.value;
}

async function workspaceWithTeams() {
	const workspace = freshWorkspace();
	await mutate(workspace, owner, {
		name: "team.create",
		args: { id: "team-eng", key: "ENG", name: "Engineering" },
	});
	await mutate(workspace, owner, {
		name: "team.create",
		args: { id: "team-ops", key: "OPS", name: "Operations" },
	});
	return workspace;
}

async function mutate(
	workspace: Workspace,
	member: MemberProfile,
	mutation: MutationInput,
	id = crypto.randomUUID(),
) {
	const result = await workspace.mutate(member, `client-${member.id}`, id, mutation);
	if (!result.ok) throw new Error(`${result.reason}: ${result.message}`);
	return result.version;
}

async function createHook(workspace: Workspace, input: Partial<WebhookInput> = {}) {
	return ok(
		await workspace.createWebhook(owner, link, {
			url: HOOK_URL,
			events: ["issue.created", "issue.updated", "comment.created"],
			teamId: null,
			agentId: null,
			...input,
		}),
	);
}

function createIssue(workspace: Workspace, member: MemberProfile, id: string, teamId = "team-eng") {
	return mutate(workspace, member, {
		name: "issue.create",
		args: { id, teamId, title: `Issue ${id}`, sortOrder: "a0" },
	});
}

async function deliveries(workspace: Workspace): Promise<WebhookDelivery[]> {
	return ok(await workspace.webhooks(owner)).deliveries;
}

/**
 * Runs the alarm until every delivery is settled: sent, failed for good, or waiting out a retry.
 * The alarm the object sets after each change runs on its own too, so a delivery may be on its
 * way already, claimed by that run, when this one finds nothing due.
 */
async function deliver(workspace: Workspace) {
	await vi.waitFor(
		async () => {
			await runDurableObjectAlarm(workspace);
			const now = Date.now();
			const unsettled = (await deliveries(workspace)).filter(
				(delivery) =>
					delivery.status === "pending" &&
					!(
						delivery.nextAttemptAt !== null &&
						delivery.nextAttemptAt > now &&
						RETRY_DELAYS_MS.includes(delivery.nextAttemptAt - delivery.updatedAt)
					),
			);
			if (unsettled.length > 0) throw new Error(`${unsettled.length} deliveries are unsettled`);
		},
		{ timeout: 5000, interval: 10 },
	);
}

/** The bodies the workspace's deliveries hold, which no answer of the object shows. */
function storedBodies(workspace: Workspace): Promise<string[]> {
	return runInDurableObject(workspace, (_, state) =>
		drizzle(state.storage, { schema })
			.select({ payload: schema.webhookDeliveries.payload })
			.from(schema.webhookDeliveries)
			.all()
			.map((row) => row.payload),
	);
}

/**
 * Makes every waiting delivery due, rather than waiting for its backoff or the time it was queued
 * for. One on its way stays claimed: made due again, another run of the alarm would send it twice.
 */
async function skipBackoff(workspace: Workspace) {
	await runInDurableObject(workspace, (_, state) => {
		const d = schema.webhookDeliveries;
		drizzle(state.storage, { schema })
			.update(d)
			.set({ nextAttemptAt: 0 })
			.where(
				and(
					eq(d.status, "pending"),
					// Queued for later, or waiting out a retry. A claim is neither.
					inArray(sql<number>`${d.nextAttemptAt} - ${d.updatedAt}`, [0, ...RETRY_DELAYS_MS]),
				),
			)
			.run();
	});
}

/**
 * A hook for each of the workspace's allowed webhooks, and a change that sends two events to each,
 * all due at once: more than go out at a time. The receiver holds on to what it gets until told
 * to answer, so ten deliveries are out and the other ten are waiting for a turn.
 */
async function deliveriesWaitingForATurn(workspace: Workspace) {
	await createIssue(workspace, owner, "parent");
	await mutate(workspace, owner, {
		name: "issue.create",
		args: {
			id: "child",
			teamId: "team-eng",
			title: "Part of it",
			sortOrder: "a1",
			parentId: "parent",
		},
	});
	const hooks = [];
	for (let n = 0; n < MAX_WEBHOOKS_PER_WORKSPACE; n++) {
		hooks.push(
			await createHook(workspace, {
				url: hookUrl(String(n)),
				events: ["issue.updated", "issue.deleted"],
			}),
		);
	}
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	const sent: string[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		const { url } = new Request(input);
		if (url.startsWith(hookUrl(""))) {
			sent.push(url);
			await answered;
		}
		return new Response(null, { status: 204 });
	});
	await mutate(workspace, owner, { name: "issue.delete", args: { id: "parent" } });
	await vi.waitFor(() => expect(sent).toHaveLength(10), { timeout: 5000, interval: 10 });
	return { hooks, sent, answer };
}

function payloadOf(request: Received | undefined): WebhookPayload {
	if (!request) throw new Error("Nothing was delivered");
	return JSON.parse(request.body) as WebhookPayload;
}

/** What arrived, in the order of the changes. Deliveries go out in parallel, in any order. */
function payloads(received: Received[]): WebhookPayload[] {
	const version = (payload: WebhookPayload) =>
		"version" in payload.data ? payload.data.version : 0;
	return received.map(payloadOf).sort((a, b) => version(a) - version(b));
}

describe("deliveries waiting for a turn", () => {
	// What would go wrong is something being sent, so these give it a moment to.
	const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

	it("are not sent once their webhook is paused", async () => {
		const workspace = await workspaceWithTeams();
		const { hooks, sent, answer } = await deliveriesWaitingForATurn(workspace);

		for (const { webhook } of hooks) {
			ok(await workspace.updateWebhook(owner, link, webhook.id, { active: false }));
		}
		answer();
		await settle();

		expect(sent).toHaveLength(10);
	});

	it("are not sent once their webhook is deleted", async () => {
		const workspace = await workspaceWithTeams();
		const { hooks, sent, answer } = await deliveriesWaitingForATurn(workspace);

		for (const { webhook } of hooks) ok(await workspace.deleteWebhook(owner, webhook.id));
		answer();
		await settle();

		expect(sent).toHaveLength(10);
	});

	it("are not sent once their webhook no longer listens to them", async () => {
		const workspace = await workspaceWithTeams();
		const { hooks, sent, answer } = await deliveriesWaitingForATurn(workspace);

		for (const { webhook } of hooks) {
			ok(await workspace.updateWebhook(owner, link, webhook.id, { events: ["issue.created"] }));
		}
		answer();
		await settle();

		expect(sent).toHaveLength(10);
	});

	it("go to their webhook's new URL", async () => {
		const workspace = await workspaceWithTeams();
		const { hooks, sent, answer } = await deliveriesWaitingForATurn(workspace);

		for (const [n, { webhook }] of hooks.entries()) {
			ok(await workspace.updateWebhook(owner, link, webhook.id, { url: hookUrl(`moved-${n}`) }));
		}
		answer();

		await vi.waitFor(() => expect(sent).toHaveLength(20), { timeout: 5000, interval: 10 });
		expect(sent.slice(10).every((url) => url.includes("/moved-"))).toBe(true);
	});

	it("go out when nothing stopped them", async () => {
		const workspace = await workspaceWithTeams();
		const { sent, answer } = await deliveriesWaitingForATurn(workspace);

		answer();

		await vi.waitFor(() => expect(sent).toHaveLength(20), { timeout: 5000, interval: 10 });
	});
});

describe("delivery", () => {
	it("signs each event so a Standard Webhooks receiver verifies it", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		const { secret } = await createHook(workspace);

		const version = await createIssue(workspace, owner, "issue-1");
		await deliver(workspace);

		expect(received).toHaveLength(1);
		const [request] = received;
		expect(request?.url).toBe(HOOK_URL);
		expect(request?.headers["content-type"]).toBe("application/json");
		const verified = new Verifier(secret).verify(request?.body ?? "", request?.headers ?? {});
		expect(verified).toEqual(payloadOf(request));
		expect(payloadOf(request)).toMatchObject({
			type: "issue.created",
			data: {
				workspace: { id: link.id, slug: link.slug },
				version,
				actor: { id: owner.id, name: owner.name, type: "person" },
				issue: {
					id: "issue-1",
					key: "ENG-1",
					title: "Issue issue-1",
					url: "https://track.test/acme/issue/ENG-1",
					status: "backlog",
					statusName: "Backlog",
					statusCategory: "backlog",
				},
			},
		});
		const [delivery] = await deliveries(workspace);
		expect(delivery).toMatchObject({
			id: request?.headers["webhook-id"],
			event: "issue.created",
			status: "delivered",
			attempts: 1,
			responseStatus: 204,
		});
	});

	it("R50: an ordinary issue webhook omits the signal field", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		await createIssue(workspace, owner, "ordinary");
		await deliver(workspace);
		const payload = payloadOf(received[0]);
		expect(payload.data).toHaveProperty("issue.id", "ordinary");
		expect(payload.data).not.toHaveProperty("issue.signal");
	});

	it("fails verification with another secret", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		const hook = await createHook(workspace);
		const rotated = ok(await workspace.rotateWebhookSecret(owner, hook.webhook.id));

		await createIssue(workspace, owner, "issue-1");
		await deliver(workspace);

		const [request] = received;
		expect(() =>
			new Verifier(hook.secret).verify(request?.body ?? "", request?.headers ?? {}),
		).toThrow();
		expect(new Verifier(rotated).verify(request?.body ?? "", request?.headers ?? {})).toBeTruthy();
	});

	it("says what an update changed, and leaves out reordering", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createIssue(workspace, owner, "issue-1");
		await createHook(workspace, { events: ["issue.updated"] });

		await mutate(workspace, owner, {
			name: "issue.update",
			args: { id: "issue-1", baseVersion: 0, patch: { status: "in_progress", sortOrder: "b0" } },
		});
		await mutate(workspace, owner, {
			name: "issue.update",
			args: { id: "issue-1", baseVersion: 0, patch: { sortOrder: "c0" } },
		});
		await mutate(workspace, owner, {
			name: "label.create",
			args: { id: "label-bug", name: "Bug", color: "#ff0000" },
		});
		await mutate(workspace, owner, {
			name: "issue.addLabel",
			args: { id: "issue-1", labelId: "label-bug" },
		});
		await deliver(workspace);

		const sent = payloads(received);
		expect(sent.map((payload) => payload.data)).toMatchObject([
			{ issue: { status: "in_progress" }, updatedFrom: { status: "backlog" } },
			{ issue: { labelIds: ["label-bug"] }, updatedFrom: { labelIds: [] } },
		]);
		const data = sent[0]?.data;
		expect(data && "updatedFrom" in data && Object.keys(data.updatedFrom)).toEqual(["status"]);
	});

	it("says when a request is accepted or declined, with intake in what changed", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		for (const id of ["issue-1", "issue-2"]) {
			await mutate(workspace, owner, {
				name: "issue.create",
				args: { id, teamId: "team-eng", title: id, sortOrder: "a0", intake: true },
			});
		}
		await createHook(workspace, { events: ["issue.created", "issue.updated"] });

		await mutate(workspace, owner, {
			name: "issue.accept",
			args: { id: "issue-1", status: "todo" },
		});
		await mutate(workspace, owner, { name: "issue.decline", args: { id: "issue-2" } });
		await deliver(workspace);

		expect(payloads(received).map((payload) => payload.data)).toMatchObject([
			{
				issue: { id: "issue-1", intake: false, status: "todo" },
				updatedFrom: { intake: true, status: "backlog" },
			},
			{
				issue: { id: "issue-2", intake: false, status: "canceled" },
				updatedFrom: { intake: true, status: "backlog" },
			},
		]);
	});

	it("sends an issue's dates and estimate, and what an update changed of them", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createHook(workspace, { events: ["issue.created", "issue.updated"] });

		await mutate(workspace, owner, {
			name: "issue.create",
			args: {
				id: "issue-1",
				teamId: "team-eng",
				title: "Launch",
				sortOrder: "a0",
				dueDate: "2026-11-20",
				estimate: 3,
			},
		});
		await mutate(workspace, owner, {
			name: "issue.update",
			args: { id: "issue-1", baseVersion: 0, patch: { dueDate: null, startDate: "2026-11-02" } },
		});
		await deliver(workspace);

		const sent = payloads(received);
		expect(sent.map((payload) => payload.data)).toMatchObject([
			{ issue: { startDate: null, dueDate: "2026-11-20", estimate: 3 } },
			{
				issue: { startDate: "2026-11-02", dueDate: null, estimate: 3 },
				updatedFrom: { startDate: null, dueDate: "2026-11-20" },
			},
		]);
	});

	it("names an issue's labels in labelIds order, and reads each name for each event", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await mutate(workspace, owner, {
			name: "label.create",
			args: { id: "label-bug", name: "Bug", color: "#ff0000" },
		});
		await mutate(workspace, owner, {
			name: "label.create",
			args: { id: "label-ui", name: "UI", color: "#00ff00" },
		});
		await createIssue(workspace, owner, "issue-1");
		await createHook(workspace, { events: ["issue.updated"] });

		await mutate(workspace, owner, {
			name: "issue.addLabel",
			args: { id: "issue-1", labelId: "label-ui" },
		});
		await mutate(workspace, owner, {
			name: "issue.addLabel",
			args: { id: "issue-1", labelId: "label-bug" },
		});
		// Renamed after the issue wore it: the next event must say so, with no stale cache.
		await mutate(workspace, owner, {
			name: "label.update",
			args: { id: "label-bug", patch: { name: "Defect" } },
		});
		await mutate(workspace, owner, {
			name: "issue.update",
			args: { id: "issue-1", baseVersion: 0, patch: { status: "in_progress" } },
		});
		await deliver(workspace);

		const sent = payloads(received);
		expect(sent.map((payload) => payload.data)).toMatchObject([
			{ issue: { labelIds: ["label-ui"], labels: [{ id: "label-ui", name: "UI" }] } },
			{
				issue: {
					labelIds: ["label-ui", "label-bug"],
					labels: [
						{ id: "label-ui", name: "UI" },
						{ id: "label-bug", name: "Bug" },
					],
				},
			},
			{
				issue: {
					labelIds: ["label-ui", "label-bug"],
					labels: [
						{ id: "label-ui", name: "UI" },
						{ id: "label-bug", name: "Defect" },
					],
				},
			},
		]);
	});

	it("names an issue's assignee as of each event, and no one when it is unassigned", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await workspace.syncMember(alice);
		await createIssue(workspace, owner, "issue-1");
		await createHook(workspace, { events: ["issue.updated"] });

		const assign = (assigneeId: string | null) =>
			mutate(workspace, owner, {
				name: "issue.update",
				args: { id: "issue-1", baseVersion: 0, patch: { assigneeId } },
			});
		await assign(alice.id);
		// Renamed while the issue is hers: the next event says so.
		await workspace.syncMember({ ...alice, name: "Alice Liddell" });
		await mutate(workspace, owner, {
			name: "issue.update",
			args: { id: "issue-1", baseVersion: 0, patch: { title: "Renamed" } },
		});
		await assign(null);
		await deliver(workspace);

		expect(payloads(received).map((payload) => payload.data)).toMatchObject([
			{ issue: { assigneeId: alice.id, assignee: { id: alice.id, name: "Alice" } } },
			{ issue: { assigneeId: alice.id, assignee: { id: alice.id, name: "Alice Liddell" } } },
			{ issue: { assigneeId: null, assignee: null }, updatedFrom: { assigneeId: alice.id } },
		]);
	});

	it("name the issue's status as its team does, and report what removing a status moves", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createIssue(workspace, owner, "issue-1");
		await createHook(workspace, { events: ["issue.updated"] });
		await mutate(workspace, owner, {
			name: "status.create",
			args: { teamId: "team-eng", key: "qa", name: "QA", category: "started", sortOrder: "a2" },
		});
		await mutate(workspace, owner, {
			name: "issue.update",
			args: { id: "issue-1", baseVersion: 0, patch: { status: "qa" } },
		});
		await mutate(workspace, owner, {
			name: "status.delete",
			args: { teamId: "team-eng", key: "qa", moveTo: "done" },
		});
		await deliver(workspace);

		expect(payloads(received).map((payload) => payload.data)).toMatchObject([
			{
				issue: { status: "qa", statusName: "QA", statusCategory: "started" },
				updatedFrom: { status: "backlog" },
			},
			{
				actor: { id: owner.id },
				issue: { status: "done", statusName: "Done", statusCategory: "completed" },
				updatedFrom: { status: "qa" },
			},
		]);
	});

	it("leaves out a label id that has no row, and keeps labelIds as they are", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await mutate(workspace, owner, {
			name: "label.create",
			args: { id: "label-bug", name: "Bug", color: "#ff0000" },
		});
		await createIssue(workspace, owner, "issue-1");
		await mutate(workspace, owner, {
			name: "issue.addLabel",
			args: { id: "issue-1", labelId: "label-bug" },
		});
		await runInDurableObject(workspace, (_, state) => {
			drizzle(state.storage, { schema })
				.update(schema.issues)
				.set({ labelIds: ["label-ghost", "label-bug"] })
				.where(eq(schema.issues.id, "issue-1"))
				.run();
		});
		await createHook(workspace, { events: ["issue.updated"] });
		await mutate(workspace, owner, {
			name: "issue.update",
			args: { id: "issue-1", baseVersion: 0, patch: { status: "in_progress" } },
		});
		await deliver(workspace);

		expect(payloadOf(received[0]).data).toMatchObject({
			issue: {
				labelIds: ["label-ghost", "label-bug"],
				labels: [{ id: "label-bug", name: "Bug" }],
			},
		});
	});

	it("names an issue's labels on a comment event", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await mutate(workspace, owner, {
			name: "label.create",
			args: { id: "label-bug", name: "Bug", color: "#ff0000" },
		});
		await createIssue(workspace, owner, "issue-1");
		await mutate(workspace, owner, {
			name: "issue.addLabel",
			args: { id: "issue-1", labelId: "label-bug" },
		});
		await createHook(workspace, { events: ["comment.created"] });
		await mutate(workspace, alice, {
			name: "comment.create",
			args: { id: "comment-1", issueId: "issue-1", body: "Reproduced" },
		});
		await deliver(workspace);

		expect(payloadOf(received[0]).data).toMatchObject({
			issue: { labels: [{ id: "label-bug", name: "Bug" }] },
			comment: { id: "comment-1" },
		});
	});

	it("carries an issue's project, and reports a change of it", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await mutate(workspace, owner, {
			name: "project.create",
			args: { id: "project-1", name: "Launch" },
		});
		await createHook(workspace, { events: ["issue.created", "issue.updated"] });

		await mutate(workspace, owner, {
			name: "issue.create",
			args: {
				id: "issue-1",
				teamId: "team-eng",
				title: "In a project",
				projectId: "project-1",
				sortOrder: "a0",
			},
		});
		await mutate(workspace, owner, {
			name: "project.delete",
			args: { id: "project-1" },
		});
		await deliver(workspace);

		const sent = payloads(received);
		expect(sent.map((payload) => payload.type)).toEqual(["issue.created", "issue.updated"]);
		expect(sent[0]?.data).toMatchObject({ issue: { projectId: "project-1" } });
		expect(sent[1]?.data).toMatchObject({
			issue: { projectId: null },
			updatedFrom: { projectId: "project-1" },
		});
	});

	it("tells of issues a completed cycle moved on, with Track as the actor", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		const timeZone = "Europe/Istanbul";
		await mutate(workspace, owner, {
			name: "team.update",
			args: {
				id: "team-eng",
				patch: { cycles: { weeks: 1, timeZone, startsOn: dayIn(timeZone, Date.now()) } },
			},
		});
		const [current, next] = (await workspace.snapshot(owner)).cycles;
		if (!current || !next) throw new Error("Cycles were not made");
		await mutate(workspace, owner, {
			name: "issue.create",
			args: {
				id: "issue-1",
				teamId: "team-eng",
				title: "Unfinished",
				cycleId: current.id,
				sortOrder: "a0",
			},
		});
		await createHook(workspace, { events: ["issue.updated"] });

		await runInDurableObject(workspace, (_, state) => {
			const db = drizzle(state.storage, { schema });
			const midnight = startOfDay(timeZone, addDays(current.endsOn, 1));
			state.storage.transactionSync(() => advanceCycles(db, midnight));
		});
		// Queued at that midnight, they would wait for it.
		await skipBackoff(workspace);
		await deliver(workspace);

		expect(payloads(received)).toEqual([
			expect.objectContaining({
				type: "issue.updated",
				data: expect.objectContaining({
					actor: { id: "system", name: "Track", type: "system" },
					issue: expect.objectContaining({ id: "issue-1", cycleId: next.id }),
					updatedFrom: { cycleId: current.id },
				}),
			}),
		]);
	});

	it("R14: sends an agent’s own comment as an agent and an approved draft as a person", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await mutate(workspace, owner, {
			name: "issue.create",
			args: { id: "issue-1", teamId: "team-eng", title: "Request", sortOrder: "a0", intake: true },
		});
		await createHook(workspace, { events: ["comment.created"] });
		await mutate(workspace, triage, {
			name: "comment.create",
			args: { id: "comment-1", issueId: "issue-1", body: "Looking into it." },
		});
		await mutate(workspace, triage, {
			name: "issue.decline",
			args: { id: "issue-1", reply: { id: "draft", body: "Out of scope." } },
		});
		const [proposal] = (await workspace.snapshot(owner)).proposals;
		if (!proposal) throw new Error("No proposal");
		await mutate(workspace, alice, { name: "proposal.accept", args: { id: proposal.id } });
		await deliver(workspace);

		expect(payloads(received)).toMatchObject([
			{
				type: "comment.created",
				data: {
					actor: { id: triage.id, name: "Triage", type: "agent" },
					comment: { body: "Looking into it." },
				},
			},
			{
				type: "comment.created",
				data: {
					actor: { id: alice.id, name: "Alice", type: "person" },
					comment: {
						body: "Out of scope.\n\nDrafted by an AI agent (Triage) and approved by a team member.",
					},
				},
			},
		]);
	});

	it("sends comments with their issue", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createIssue(workspace, owner, "issue-1");
		await createHook(workspace, { events: ["comment.created", "comment.deleted"] });

		await mutate(workspace, alice, {
			name: "comment.create",
			args: { id: "comment-1", issueId: "issue-1", body: "On it" },
		});
		await mutate(workspace, alice, { name: "comment.delete", args: { id: "comment-1" } });
		await deliver(workspace);

		expect(payloads(received)).toMatchObject([
			{
				type: "comment.created",
				data: {
					actor: { id: alice.id },
					comment: { id: "comment-1", body: "On it" },
					issue: { key: "ENG-1" },
				},
			},
			{ type: "comment.deleted", data: { comment: { id: "comment-1" } } },
		]);
	});

	// AGT-388: an agent's inbox delivers a request to the members it waits on, and reads them here.
	it("sends a comment's routing as list_changes gives it, and none for an ordinary comment", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createIssue(workspace, owner, "issue-1");
		await createHook(workspace, {
			events: ["comment.created", "comment.updated", "comment.deleted"],
		});
		const routing = {
			type: "question" as const,
			waiting_on: [owner.id],
			requires_reply: true,
			due_at: "2030-01-01T00:00:00.000Z",
		};

		await mutate(workspace, alice, {
			name: "comment.create",
			args: { id: "asked", issueId: "issue-1", body: "Who owns this?", routing },
		});
		await mutate(workspace, alice, {
			name: "comment.update",
			args: { id: "asked", body: "Who owns this one?" },
		});
		await mutate(workspace, alice, { name: "comment.delete", args: { id: "asked" } });
		await mutate(workspace, alice, {
			name: "comment.create",
			args: { id: "plain", issueId: "issue-1", body: "On it" },
		});
		await deliver(workspace);

		const sent = payloads(received).flatMap((each) =>
			"comment" in each.data ? [{ type: each.type, comment: each.data.comment }] : [],
		);
		expect(sent.map((each) => [each.type, each.comment.id])).toEqual([
			["comment.created", "asked"],
			["comment.updated", "asked"],
			["comment.deleted", "asked"],
			["comment.created", "plain"],
		]);
		for (const each of sent.slice(0, 3)) expect(each.comment.routing).toEqual(routing);
		expect(sent[3]?.comment).not.toHaveProperty("routing");
	});

	it("sends project updates with their project, only to webhooks for every team", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await mutate(workspace, owner, {
			name: "project.create",
			args: { id: "project-1", name: "Launch" },
		});
		const events = [
			"project_update.created",
			"project_update.updated",
			"project_update.deleted",
		] as const;
		await createHook(workspace, { events: [...events] });
		await createHook(workspace, {
			url: hookUrl("eng"),
			events: [...events],
			teamId: "team-eng",
		});

		await mutate(workspace, alice, {
			name: "projectUpdate.create",
			args: { id: "update-1", projectId: "project-1", health: "at_risk", body: "Blocked" },
		});
		await mutate(workspace, alice, {
			name: "projectUpdate.update",
			args: { id: "update-1", patch: { health: "on_track" } },
		});
		await mutate(workspace, alice, { name: "projectUpdate.delete", args: { id: "update-1" } });
		await deliver(workspace);

		expect(received.every((request) => request.url === HOOK_URL)).toBe(true);
		expect(payloads(received)).toMatchObject([
			{
				type: "project_update.created",
				data: {
					workspace: { slug: "acme" },
					actor: { id: alice.id, type: "person" },
					project: {
						id: "project-1",
						name: "Launch",
						url: "https://track.test/acme/project/project-1",
					},
					update: { id: "update-1", health: "at_risk", body: "Blocked", authorId: alice.id },
				},
			},
			{ type: "project_update.updated", data: { update: { health: "on_track" } } },
			{ type: "project_update.deleted", data: { update: { id: "update-1" } } },
		]);
	});

	it("records only the deliveries of the test that is running", async () => {
		// A webhook left over from an earlier test, whose retry its alarm still sends.
		const earlier = await workspaceWithTeams();
		await createHook(earlier, { url: `https://hooks.test/run-${run - 1}/track` });
		const received = receiver();
		await createIssue(earlier, owner, "earlier-1");
		await deliver(earlier);
		expect(received).toEqual([]);
		expect(await deliveries(earlier)).toMatchObject([{ status: "delivered" }]);

		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");
		await deliver(workspace);
		expect(received.map(payloadOf)).toMatchObject([{ type: "issue.created" }]);
	});

	it("retries a failed delivery with backoff, then gives up", async () => {
		const received = receiver(() => 503);
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");

		await deliver(workspace);
		const [failed] = await deliveries(workspace);
		expect(failed).toMatchObject({ status: "pending", attempts: 1, responseStatus: 503 });
		expect((failed?.nextAttemptAt ?? 0) - (failed?.updatedAt ?? 0)).toBe(RETRY_DELAYS_MS[0]);

		for (const _ of RETRY_DELAYS_MS) {
			await skipBackoff(workspace);
			await deliver(workspace);
		}
		expect(received).toHaveLength(RETRY_DELAYS_MS.length + 1);
		// Each retry carries the same id, so a receiver can tell a retry from a new event.
		expect(new Set(received.map((request) => request.headers["webhook-id"])).size).toBe(1);
		expect(await deliveries(workspace)).toMatchObject([
			{
				status: "failed",
				attempts: RETRY_DELAYS_MS.length + 1,
				nextAttemptAt: null,
				error: "The receiver answered 503",
			},
		]);
	});

	it("counts an attempt as it is claimed, so one that never comes back still counts", async () => {
		const workspace = await workspaceWithTeams();
		const alarm = await holdAlarm(workspace);
		await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");
		// The claim alone, as when the object is reset before the send comes back.
		const stored = await runInDurableObject(workspace, (_, state) => {
			const db = drizzle(state.storage, { schema });
			expect(claimDue(db, Date.now())).toHaveLength(1);
			return db
				.select({ attempts: schema.webhookDeliveries.attempts })
				.from(schema.webhookDeliveries)
				.all();
		});
		expect(stored).toEqual([{ attempts: 1 }]);
		alarm.mockRestore();
	});

	it("delivers on a retry once the receiver is back", async () => {
		receiver((count) => (count === 1 ? 500 : 200));
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");

		await deliver(workspace);
		await skipBackoff(workspace);
		await deliver(workspace);

		expect(await deliveries(workspace)).toMatchObject([
			{ status: "delivered", attempts: 2, responseStatus: 200, error: null },
		]);
	});

	it("keeps a delivery's body only while it may still be sent", async () => {
		const received = receiver((count) => (count === 1 ? 500 : 200));
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");

		await deliver(workspace);
		// The retry needs it.
		expect(await storedBodies(workspace)).toEqual([received[0]?.body]);

		await skipBackoff(workspace);
		await deliver(workspace);
		expect(received[1]?.body).toBe(received[0]?.body);
		expect(await deliveries(workspace)).toMatchObject([
			{ status: "delivered", event: "issue.created", attempts: 2, responseStatus: 200 },
		]);
		expect(await storedBodies(workspace)).toEqual([""]);
	});

	it("keeps no body of a delivery it gave up on", async () => {
		receiver(() => 503);
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");
		for (const _ of [...RETRY_DELAYS_MS, "the first try"]) {
			await skipBackoff(workspace);
			await deliver(workspace);
		}
		expect(await deliveries(workspace)).toMatchObject([
			{ status: "failed", error: "The receiver answered 503" },
		]);
		expect(await storedBodies(workspace)).toEqual([""]);
	});

	it("takes the bodies out of deliveries that finished before it did so", async () => {
		const received = receiver(() => 500);
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");
		await deliver(workspace);
		await runInDurableObject(workspace, (_, state) => {
			const db = drizzle(state.storage, { schema });
			const [waiting] = db.select().from(schema.webhookDeliveries).all();
			if (!waiting) throw new Error("Nothing was queued");
			const finished = { ...waiting, nextAttemptAt: null, updatedAt: Date.now() };
			db.insert(schema.webhookDeliveries)
				.values([
					{ ...finished, id: "old-delivered", status: "delivered" },
					{ ...finished, id: "old-failed", status: "failed" },
				])
				.run();
			pruneDeliveries(db, Date.now());
		});
		expect((await storedBodies(workspace)).sort()).toEqual(["", "", received[0]?.body]);
		expect(await deliveries(workspace)).toHaveLength(3);
	});

	it("counts an unreachable receiver as a failure", async () => {
		vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Network connection lost"));
		const workspace = await workspaceWithTeams();
		const { webhook } = await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");

		await deliver(workspace);

		expect(await deliveries(workspace)).toMatchObject([
			{
				status: "pending",
				attempts: 1,
				responseStatus: null,
				error: "Could not reach the receiver: Network connection lost",
			},
		]);
		// The retry would go out seconds from now, into a later test's receiver; pausing drops it.
		ok(await workspace.updateWebhook(owner, link, webhook.id, { active: false }));
	});

	it("queues nothing for a rejected or repeated mutation", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createHook(workspace);

		await createIssue(workspace, owner, "issue-1");
		const repeated = await workspace.mutate(owner, `client-${owner.id}`, "same-id", {
			name: "issue.create",
			args: { id: "issue-2", teamId: "team-eng", title: "Once", sortOrder: "a1" },
		});
		await workspace.mutate(owner, `client-${owner.id}`, "same-id", {
			name: "issue.create",
			args: { id: "issue-2", teamId: "team-eng", title: "Once", sortOrder: "a1" },
		});
		const rejected = await workspace.mutate(owner, `client-${owner.id}`, "other-id", {
			name: "issue.create",
			args: { id: "issue-3", teamId: "team-missing", title: "Nowhere", sortOrder: "a2" },
		});
		await deliver(workspace);

		expect(repeated.ok).toBe(true);
		expect(rejected.ok).toBe(false);
		expect(payloads(received).map((payload) => payload.data)).toMatchObject([
			{ issue: { id: "issue-1" } },
			{ issue: { id: "issue-2" } },
		]);
	});
});

describe("filters", () => {
	it("does not send an agent's own changes to its webhook", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await workspace.syncMember(triage);
		const forTriage = await createHook(workspace, { agentId: triage.id });
		const forEveryone = await createHook(workspace, { url: hookUrl("everyone") });

		await createIssue(workspace, triage, "by-agent");
		await createIssue(workspace, alice, "by-person");
		await deliver(workspace);

		const sent = (await deliveries(workspace)).map((delivery) => delivery.webhookId);
		expect(sent.filter((id) => id === forTriage.webhook.id)).toHaveLength(1);
		expect(sent.filter((id) => id === forEveryone.webhook.id)).toHaveLength(2);
		const toTriage = received.filter((request) => request.url === HOOK_URL).map(payloadOf);
		expect(toTriage).toMatchObject([{ data: { actor: { id: alice.id, type: "person" } } }]);
		const fromAgent = received.filter((request) => request.url !== HOOK_URL).map(payloadOf);
		expect(fromAgent).toContainEqual(
			expect.objectContaining({
				data: expect.objectContaining({ actor: { id: triage.id, name: "Triage", type: "agent" } }),
			}),
		);
	});

	it("sends only the events and team a webhook asks for", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createHook(workspace, { events: ["comment.created"], teamId: "team-eng" });

		await createIssue(workspace, owner, "eng-1", "team-eng");
		await createIssue(workspace, owner, "ops-1", "team-ops");
		for (const issueId of ["eng-1", "ops-1"]) {
			await mutate(workspace, owner, {
				name: "comment.create",
				args: { id: `comment-${issueId}`, issueId, body: "Hello" },
			});
		}
		await deliver(workspace);

		expect(received.map(payloadOf)).toMatchObject([
			{ type: "comment.created", data: { issue: { id: "eng-1" } } },
		]);
	});

	it("queues nothing while paused, and drops what was waiting", async () => {
		const received = receiver(() => 500);
		const workspace = await workspaceWithTeams();
		const { webhook } = await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");
		await deliver(workspace);

		const paused = ok(await workspace.updateWebhook(owner, link, webhook.id, { active: false }));
		await createIssue(workspace, owner, "issue-2");
		await skipBackoff(workspace);
		await deliver(workspace);

		expect(paused.active).toBe(false);
		expect(received).toHaveLength(1);
		expect(await deliveries(workspace)).toMatchObject([
			{ status: "failed", error: "Webhook paused" },
		]);
		expect(await storedBodies(workspace)).toEqual([""]);
	});

	it("drops what was waiting about a team the webhook no longer hears", async () => {
		const received = receiver((count) => (count === 1 ? 500 : 204));
		const workspace = await workspaceWithTeams();
		const { webhook } = await createHook(workspace, { teamId: "team-eng" });
		await createIssue(workspace, owner, "eng-1");
		await deliver(workspace);

		ok(await workspace.updateWebhook(owner, link, webhook.id, { teamId: "team-ops" }));
		await createIssue(workspace, owner, "ops-1", "team-ops");
		await skipBackoff(workspace);
		await deliver(workspace);

		expect(payloads(received).map((payload) => payload.type)).toEqual([
			"issue.created",
			"issue.created",
		]);
		expect(payloadOf(received[1])).toMatchObject({ data: { issue: { id: "ops-1" } } });
		expect(await deliveries(workspace)).toMatchObject([
			{ status: "delivered" },
			{ status: "failed", error: "The webhook no longer hears that team", attempts: 1 },
		]);
	});

	it("does not send twice what is on its way while a backoff is skipped", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");
		// The object's own alarm has claimed it, and the receiver has yet to answer.
		await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalled(), { interval: 1 });

		await skipBackoff(workspace);
		// Another run of the alarm, as a later change would set one.
		await runInDurableObject(workspace, (_, state) => state.storage.setAlarm(Date.now() + 60_000));
		await runDurableObjectAlarm(workspace);
		await deliver(workspace);

		expect(received).toHaveLength(1);
	});

	it("drops what was waiting of an event the webhook no longer listens to", async () => {
		const received = receiver(() => 500);
		const workspace = await workspaceWithTeams();
		const { webhook } = await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");
		await mutate(workspace, owner, {
			name: "comment.create",
			args: { id: "comment-1", issueId: "issue-1", body: "Hello" },
		});
		await deliver(workspace);
		expect(received).toHaveLength(2);

		ok(await workspace.updateWebhook(owner, link, webhook.id, { events: ["comment.created"] }));
		await skipBackoff(workspace);
		await deliver(workspace);

		// Only the comment is tried again.
		expect(received.slice(2).map((request) => payloadOf(request).type)).toEqual([
			"comment.created",
		]);
		const byEvent = Object.fromEntries(
			(await deliveries(workspace)).map((delivery) => [delivery.event, delivery]),
		);
		expect(byEvent["issue.created"]).toMatchObject({
			status: "failed",
			error: "The webhook no longer listens to that event",
		});
		expect(byEvent["comment.created"]).toMatchObject({ status: "pending", attempts: 2 });
	});

	it("drops what was waiting of the changes its new agent made itself", async () => {
		const received = receiver(() => 500);
		const workspace = await workspaceWithTeams();
		await workspace.syncMember(triage);
		const { webhook } = await createHook(workspace);
		await createIssue(workspace, triage, "by-agent");
		await createIssue(workspace, alice, "by-person");
		await deliver(workspace);

		ok(await workspace.updateWebhook(owner, link, webhook.id, { agentId: triage.id }));
		await skipBackoff(workspace);
		await deliver(workspace);

		expect(received.slice(2).map(payloadOf)).toMatchObject([{ data: { actor: { id: alice.id } } }]);
		const failed = (await deliveries(workspace)).filter((d) => d.status === "failed");
		expect(failed).toMatchObject([{ error: "The change was the webhook's agent's own" }]);
	});

	it("sends what still waits to a new URL, and a test whatever it listens to", async () => {
		const received = receiver((count) => (count <= 2 ? 500 : 204));
		const workspace = await workspaceWithTeams();
		const { webhook } = await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");
		ok(await workspace.testWebhook(owner, link, webhook.id));
		await deliver(workspace);

		const moved = hookUrl("moved");
		ok(
			await workspace.updateWebhook(owner, link, webhook.id, {
				url: moved,
				events: ["comment.created"],
			}),
		);
		await skipBackoff(workspace);
		await deliver(workspace);

		expect(received.slice(2).map((request) => [request.url, payloadOf(request).type])).toEqual([
			[moved, "webhook.test"],
		]);
	});
});

describe("outbound-excluded intake issues", () => {
	it("never puts copied respondent text in outbound issue payloads, including either side of relations", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createIssue(workspace, owner, "ordinary-a");
		await createIssue(workspace, owner, "ordinary-b", "team-ops");
		await workspace.syncMember(triage);
		await mutate(workspace, owner, {
			name: "agent.update",
			args: { id: triage.id, patch: { proposes: ["status"] } },
		});
		await mutate(workspace, owner, {
			name: "team.update",
			args: { id: "team-eng", patch: { intakeForm: true } },
		});
		await mutate(workspace, owner, {
			name: "team.followIntake",
			args: { teamId: "team-eng", following: true },
		});
		const keys = ok(await workspace.teamIntakeKeys(owner, "team-eng"));
		if (!keys.formKey) throw new Error("No form key");
		await createHook(workspace, {
			events: [
				"issue.created",
				"issue.updated",
				"issue.deleted",
				"comment.created",
				"comment.updated",
				"comment.deleted",
				"proposal.created",
				"proposal.updated",
				"proposal.accepted",
				"proposal.dismissed",
				"relation.created",
				"relation.deleted",
			],
		});

		expect(
			await workspace.fileRequest({
				via: "form",
				key: keys.formKey,
				title: "Ordinary request",
				description: "ordinary intake text",
				sortOrder: "a4",
			}),
		).toBe(true);
		const ordinaryCount = (await deliveries(workspace)).length;
		expect(ordinaryCount).toBe(1);

		const copied = "copied respondent note with @owner and https://respondent.example/private";
		expect(
			await workspace.fileRequest({
				via: "form",
				key: keys.formKey,
				title: "Private feedback",
				description: copied,
				sortOrder: "a5",
				outboundExcluded: true,
			}),
		).toBe(true);
		const snapshot = await workspace.snapshot(owner);
		const privateIssue = snapshot.issues.find((issue) => issue.title === "Private feedback");
		if (!privateIssue) throw new Error("Excluded request did not sync internally");
		expect(privateIssue).toMatchObject({ intake: true, description: copied });
		expect(snapshot.inbox.some((item) => item.issueId === privateIssue.id)).toBe(true);

		const issueId = privateIssue.id;
		const indexed = await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema }).all<{ issueId: string }>(
				sql`select issue_id as issueId from issue_search_docs where issue_id = ${issueId}`,
			),
		);
		expect(indexed).toEqual([{ issueId }]);
		await mutate(workspace, owner, {
			name: "issue.update",
			args: { id: issueId, baseVersion: 0, patch: { title: `Edited ${copied}` } },
		});
		await mutate(workspace, owner, {
			name: "comment.create",
			args: { id: "private-comment", issueId, body: copied },
		});
		await mutate(workspace, owner, {
			name: "comment.update",
			args: { id: "private-comment", body: `updated ${copied}` },
		});
		await mutate(workspace, owner, {
			name: "comment.delete",
			args: { id: "private-comment" },
		});
		const proposed = await workspace.mutate(triage, `client-${triage.id}`, crypto.randomUUID(), {
			name: "issue.update",
			args: { id: issueId, baseVersion: 0, patch: { status: "in_progress" } },
		} as MutationInput);
		if (!proposed.ok) throw new Error(`proposal refused: ${proposed.message}`);
		const [proposal] = proposed.proposed;
		if (!proposal) throw new Error("No proposal");
		await mutate(workspace, owner, { name: "proposal.dismiss", args: { id: proposal.id } });
		await mutate(workspace, owner, {
			name: "relation.create",
			args: { id: "rel-private-first", type: "related", issueId, relatedIssueId: "ordinary-a" },
		});
		await mutate(workspace, owner, { name: "relation.delete", args: { id: "rel-private-first" } });
		await mutate(workspace, owner, {
			name: "relation.create",
			args: {
				id: "rel-private-second",
				type: "related",
				issueId: "ordinary-b",
				relatedIssueId: issueId,
			},
		});
		await mutate(workspace, owner, { name: "relation.delete", args: { id: "rel-private-second" } });
		await mutate(workspace, owner, { name: "issue.accept", args: { id: issueId, status: "todo" } });
		await mutate(workspace, owner, { name: "issue.delete", args: { id: issueId } });

		expect(await deliveries(workspace)).toHaveLength(ordinaryCount);
		await deliver(workspace);
		expect(received).toHaveLength(1);
		expect(payloadOf(received[0])).toMatchObject({
			type: "issue.created",
			data: { issue: { title: "Ordinary request" } },
		});
		expect(JSON.stringify(received)).not.toContain("copied respondent note");
		expect(JSON.stringify(received)).not.toContain("respondent.example");
	});
});

describe("proposals", () => {
	const PROPOSAL_EVENTS: WebhookInput["events"] = [
		"proposal.created",
		"proposal.updated",
		"proposal.accepted",
		"proposal.dismissed",
	];
	// A function, as each test's receivers live under a path of their own.
	const otherUrl = () => hookUrl("other");

	/** A workspace whose triage agent only proposes status and priority changes. */
	async function proposingWorkspace() {
		const workspace = await workspaceWithTeams();
		await workspace.syncMember(triage);
		await mutate(workspace, owner, {
			name: "agent.update",
			args: { id: triage.id, patch: { proposes: ["status", "priority"] } },
		});
		await createIssue(workspace, owner, "issue-1");
		return workspace;
	}

	/** Has the agent propose, and returns the open proposals it was told about. */
	async function propose(workspace: Workspace, issueId: string, patch: Record<string, unknown>) {
		const result = await workspace.mutate(triage, `client-${triage.id}`, crypto.randomUUID(), {
			name: "issue.update",
			args: { id: issueId, baseVersion: 0, patch },
		} as MutationInput);
		if (!result.ok) throw new Error(`${result.reason}: ${result.message}`);
		return result.proposed;
	}

	const decide = (
		workspace: Workspace,
		person: MemberProfile,
		name: "proposal.accept" | "proposal.dismiss",
		id: string,
	) => mutate(workspace, person, { name, args: { id } });

	const types = (received: Received[]) => payloads(received).map((payload) => payload.type);

	it("names the labels of a proposal's issue", async () => {
		const received = receiver();
		const workspace = await proposingWorkspace();
		await mutate(workspace, owner, {
			name: "label.create",
			args: { id: "label-bug", name: "Bug", color: "#ff0000" },
		});
		await mutate(workspace, owner, {
			name: "issue.addLabel",
			args: { id: "issue-1", labelId: "label-bug" },
		});
		await createHook(workspace, { events: ["proposal.created"] });

		await propose(workspace, "issue-1", { status: "done" });
		await deliver(workspace);

		expect(payloads(received)).toMatchObject([
			{
				type: "proposal.created",
				data: { issue: { labels: [{ id: "label-bug", name: "Bug" }] } },
			},
		]);
	});

	it("tells of every step in a proposal's life, with who decided", async () => {
		const received = receiver();
		const workspace = await proposingWorkspace();
		await createHook(workspace, { events: PROPOSAL_EVENTS });

		const [status] = await propose(workspace, "issue-1", { status: "done" });
		await propose(workspace, "issue-1", { status: "in_progress" });
		await decide(workspace, alice, "proposal.accept", status?.id ?? "");
		const [priority] = await propose(workspace, "issue-1", { priority: 2 });
		await decide(workspace, alice, "proposal.dismiss", priority?.id ?? "");
		// Proposing what the issue already has withdraws the open proposal.
		const [again] = await propose(workspace, "issue-1", { priority: 3 });
		await propose(workspace, "issue-1", { priority: 0 });
		await deliver(workspace);

		expect(types(received)).toEqual([
			"proposal.created",
			"proposal.updated",
			"proposal.accepted",
			"proposal.created",
			"proposal.dismissed",
			"proposal.created",
			"proposal.dismissed",
		]);
		const [created, updated, accepted, , dismissed, , withdrawn] = payloads(received);
		expect(created).toMatchObject({
			type: "proposal.created",
			data: {
				actor: { id: triage.id, type: "agent" },
				issue: { id: "issue-1", key: "ENG-1" },
				proposal: {
					id: status?.id,
					issueId: "issue-1",
					issueKey: "ENG-1",
					agentId: triage.id,
					change: { type: "status", to: "done" },
					createdAt: status?.createdAt,
					updatedAt: status?.updatedAt,
				},
			},
		});
		expect(updated).toMatchObject({
			data: { proposal: { id: status?.id, change: { type: "status", to: "in_progress" } } },
		});
		expect(accepted).toMatchObject({
			data: {
				actor: { id: alice.id, type: "person" },
				proposal: { id: status?.id, change: { type: "status", to: "in_progress" } },
				decidedBy: { id: alice.id, name: "Alice", type: "person" },
				decidedAt: expect.any(Number),
			},
		});
		expect(dismissed).toMatchObject({
			data: {
				actor: { id: alice.id },
				proposal: { id: priority?.id },
				decidedBy: { id: alice.id },
			},
		});
		expect(withdrawn).toMatchObject({
			data: {
				actor: { id: triage.id, type: "agent" },
				proposal: { id: again?.id },
				decidedBy: { id: triage.id, type: "agent" },
			},
		});
	});

	it("sends an agent's webhook what people decided, not what the agent did", async () => {
		const received = receiver();
		const workspace = await proposingWorkspace();
		await createHook(workspace, {
			agentId: triage.id,
			events: [...PROPOSAL_EVENTS, "issue.updated"],
		});

		const [status] = await propose(workspace, "issue-1", { status: "done" });
		await propose(workspace, "issue-1", { status: "in_progress" });
		await decide(workspace, alice, "proposal.accept", status?.id ?? "");
		const [priority] = await propose(workspace, "issue-1", { priority: 2 });
		await decide(workspace, alice, "proposal.dismiss", priority?.id ?? "");
		await propose(workspace, "issue-1", { priority: 3 });
		await propose(workspace, "issue-1", { priority: 0 });
		await deliver(workspace);

		// The accepted change keeps its own issue.updated, made by the person.
		expect(
			received
				.map(payloadOf)
				.map((payload) => payload.type)
				.sort(),
		).toEqual(["issue.updated", "proposal.accepted", "proposal.dismissed"]);
		for (const payload of received.map(payloadOf)) {
			expect(payload.data).toMatchObject({ actor: { id: alice.id } });
		}
	});

	it("limits proposal events to the webhook's team", async () => {
		const received = receiver();
		const workspace = await proposingWorkspace();
		await createIssue(workspace, owner, "ops-1", "team-ops");
		await createHook(workspace, { events: PROPOSAL_EVENTS, teamId: "team-eng" });

		await propose(workspace, "issue-1", { status: "done" });
		await propose(workspace, "ops-1", { status: "done" });
		await deliver(workspace);

		expect(received.map(payloadOf)).toMatchObject([
			{ type: "proposal.created", data: { issue: { id: "issue-1" } } },
		]);
	});

	it("says nothing of open proposals when their issue is deleted", async () => {
		const received = receiver();
		const workspace = await proposingWorkspace();
		await createHook(workspace, { events: [...PROPOSAL_EVENTS, "issue.deleted"], url: otherUrl() });

		await propose(workspace, "issue-1", { status: "done" });
		await mutate(workspace, owner, { name: "issue.delete", args: { id: "issue-1" } });
		await deliver(workspace);

		expect(types(received)).toEqual(["proposal.created", "issue.deleted"]);
	});

	it("subscribes to proposal events only when asked", async () => {
		const received = receiver();
		const workspace = await proposingWorkspace();
		await createHook(workspace);

		await propose(workspace, "issue-1", { status: "done" });
		await deliver(workspace);

		expect(received).toHaveLength(0);
	});
});

describe("relations", () => {
	const RELATION_EVENTS: WebhookInput["events"] = ["relation.created", "relation.deleted"];

	const relate = (
		workspace: Workspace,
		id: string,
		type: "blocks" | "duplicate" | "related",
		issueId: string,
		relatedIssueId: string,
	) =>
		mutate(workspace, alice, {
			name: "relation.create",
			args: { id, type, issueId, relatedIssueId },
		});

	async function relatingWorkspace() {
		const workspace = await workspaceWithTeams();
		await createIssue(workspace, owner, "issue-1");
		await createIssue(workspace, owner, "issue-2");
		return workspace;
	}

	const relationId = (payload: WebhookPayload) =>
		"relation" in payload.data ? payload.data.relation.id : undefined;
	const types = (received: Received[]) => payloads(received).map((payload) => payload.type);

	it("tells of a relation added and removed, with both issues", async () => {
		const received = receiver();
		const workspace = await relatingWorkspace();
		await createHook(workspace, { events: RELATION_EVENTS });

		await relate(workspace, "rel-1", "blocks", "issue-1", "issue-2");
		await mutate(workspace, alice, { name: "relation.delete", args: { id: "rel-1" } });
		await deliver(workspace);

		const [created, deleted] = payloads(received);
		expect(types(received)).toEqual(["relation.created", "relation.deleted"]);
		expect(created).toMatchObject({
			data: {
				actor: { id: alice.id, type: "person" },
				issue: { id: "issue-1", key: "ENG-1" },
				relatedIssue: { id: "issue-2", key: "ENG-2", url: "https://track.test/acme/issue/ENG-2" },
				relation: { id: "rel-1", type: "blocks", issueId: "issue-1", relatedIssueId: "issue-2" },
			},
		});
		expect(deleted).toMatchObject({
			data: {
				issue: { id: "issue-1" },
				relatedIssue: { id: "issue-2" },
				relation: { id: "rel-1", type: "blocks" },
			},
		});
	});

	it("tells of the relation a new one replaces, and says nothing when nothing changed", async () => {
		const received = receiver();
		const workspace = await relatingWorkspace();
		await createHook(workspace, { events: RELATION_EVENTS });

		await relate(workspace, "rel-1", "blocks", "issue-1", "issue-2");
		await relate(workspace, "rel-2", "blocks", "issue-1", "issue-2");
		await relate(workspace, "rel-3", "duplicate", "issue-1", "issue-2");
		await deliver(workspace);

		expect(payloads(received).map((payload) => [payload.type, relationId(payload)])).toEqual([
			["relation.created", "rel-1"],
			["relation.deleted", "rel-1"],
			["relation.created", "rel-3"],
		]);
	});

	it("tells of a deleted issue's relations, so what it blocked is unblocked", async () => {
		const received = receiver();
		const workspace = await relatingWorkspace();
		await createIssue(workspace, owner, "issue-3");
		await relate(workspace, "rel-1", "blocks", "issue-1", "issue-2");
		await relate(workspace, "rel-2", "related", "issue-3", "issue-1");
		await createHook(workspace, { events: [...RELATION_EVENTS, "issue.deleted"] });

		await mutate(workspace, owner, { name: "issue.delete", args: { id: "issue-1" } });
		await deliver(workspace);

		expect(types(received).sort()).toEqual([
			"issue.deleted",
			"relation.deleted",
			"relation.deleted",
		]);
		const deleted = payloads(received).filter((payload) => payload.type === "relation.deleted");
		expect(deleted).toMatchObject([
			{
				data: {
					actor: { id: owner.id },
					relation: { id: "rel-1" },
					relatedIssue: { id: "issue-2" },
				},
			},
			{
				data: {
					relation: { id: "rel-2" },
					issue: { id: "issue-3" },
					relatedIssue: { id: "issue-1" },
				},
			},
		]);
	});

	it("reaches a team's webhook from either end of a relation", async () => {
		const received = receiver();
		const workspace = await relatingWorkspace();
		await createIssue(workspace, owner, "ops-1", "team-ops");
		await createIssue(workspace, owner, "ops-2", "team-ops");
		await createHook(workspace, { events: RELATION_EVENTS, teamId: "team-eng" });

		await relate(workspace, "rel-1", "blocks", "issue-1", "ops-1");
		await relate(workspace, "rel-2", "blocks", "ops-1", "issue-2");
		await relate(workspace, "rel-3", "blocks", "ops-1", "ops-2");
		await deliver(workspace);

		expect(payloads(received).map((payload) => relationId(payload))).toEqual(["rel-1", "rel-2"]);
	});

	it("sends an agent's webhook what people did to relations, not its own", async () => {
		const received = receiver();
		const workspace = await relatingWorkspace();
		await workspace.syncMember(triage);
		await createHook(workspace, { events: RELATION_EVENTS, agentId: triage.id });

		await mutate(workspace, triage, {
			name: "relation.create",
			args: { id: "rel-1", type: "related", issueId: "issue-1", relatedIssueId: "issue-2" },
		});
		await mutate(workspace, alice, { name: "relation.delete", args: { id: "rel-1" } });
		await deliver(workspace);

		expect(payloads(received)).toMatchObject([
			{ type: "relation.deleted", data: { actor: { id: alice.id } } },
		]);
	});

	it("subscribes to relation events only when asked", async () => {
		const received = receiver();
		const workspace = await relatingWorkspace();
		await createHook(workspace);

		await relate(workspace, "rel-1", "blocks", "issue-1", "issue-2");
		await deliver(workspace);

		expect(received).toHaveLength(0);
	});
});

describe("management", () => {
	it("is for admins only", async () => {
		const workspace = await workspaceWithTeams();
		const { webhook } = await createHook(workspace);

		const attempts = [
			await workspace.webhooks(alice),
			await workspace.createWebhook(alice, link, {
				url: HOOK_URL,
				events: ["issue.created"],
				teamId: null,
				agentId: null,
			}),
			await workspace.updateWebhook(alice, link, webhook.id, { active: false }),
			await workspace.rotateWebhookSecret(alice, webhook.id),
			await workspace.testWebhook(alice, link, webhook.id),
			await workspace.deleteWebhook(alice, webhook.id),
			await workspace.webhooks(triage),
		];
		for (const result of attempts) expect(result).toMatchObject({ ok: false, reason: "forbidden" });
		expect(ok(await workspace.webhooks(owner)).webhooks).toHaveLength(1);
	});

	it("never shows the secret again", async () => {
		const workspace = await workspaceWithTeams();
		const { webhook, secret } = await createHook(workspace);

		expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{32}$/);
		expect(webhook.secretStart).toBe(secret.slice(0, 10));
		expect(JSON.stringify(await workspace.webhooks(owner))).not.toContain(secret);
	});

	it("refuses URLs and targets it cannot send to", async () => {
		const workspace = await workspaceWithTeams();
		const input: WebhookInput = {
			url: HOOK_URL,
			events: ["issue.created"],
			teamId: null,
			agentId: null,
		};
		const refused = async (patch: Partial<WebhookInput>, message: string | RegExp) =>
			expect(await workspace.createWebhook(owner, link, { ...input, ...patch })).toMatchObject({
				ok: false,
				message: expect.stringMatching(message),
			});

		await refused({ url: "http://hooks.test/track" }, "Use an https URL");
		await refused({ url: "https://track.test/api/hook" }, "cannot point at Track itself");
		await refused({ url: "https://track.test./api/hook" }, "cannot point at Track itself");
		await refused({ url: "https://user:pass@hooks.test/" }, "user name and password");
		await refused({ url: "ftp://hooks.test/" }, "http or https URL");
		await refused({ events: [] }, "at least one event");
		await refused({ teamId: "team-missing" }, "Team not found");
		await refused({ agentId: alice.id }, "Agent not found");

		// Local development runs on plain http, and so may its receivers.
		const local = { ...link, origin: "http://localhost:4710" };
		expect(
			await workspace.createWebhook(owner, local, { ...input, url: "http://localhost:9000/hook" }),
		).toMatchObject({ ok: true });
	});

	it("allows a limited number of webhooks", async () => {
		const workspace = await workspaceWithTeams();
		for (let i = 0; i < 10; i++) await createHook(workspace);
		expect(
			await workspace.createWebhook(owner, link, {
				url: HOOK_URL,
				events: ["issue.created"],
				teamId: null,
				agentId: null,
			}),
		).toMatchObject({ ok: false, message: expect.stringContaining("at most 10") });
	});

	it("sends a test event on request, and deletes with its deliveries", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		const { webhook, secret } = await createHook(workspace, { events: ["issue.deleted"] });

		ok(await workspace.testWebhook(owner, link, webhook.id));
		await deliver(workspace);

		const [request] = received;
		expect(new Verifier(secret).verify(request?.body ?? "", request?.headers ?? {})).toMatchObject({
			type: "webhook.test",
			data: { workspace: { slug: "acme" }, webhookId: webhook.id },
		});

		ok(await workspace.deleteWebhook(owner, webhook.id));
		expect(ok(await workspace.webhooks(owner))).toEqual({ webhooks: [], deliveries: [] });
		expect(await workspace.deleteWebhook(owner, webhook.id)).toMatchObject({
			ok: false,
			reason: "not_found",
		});
	});

	it("links issues under the workspace's current slug", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createHook(workspace);

		await workspace.relink("acme-inc");
		await createIssue(workspace, owner, "issue-1");
		await deliver(workspace);

		expect(payloadOf(received[0]).data).toMatchObject({
			workspace: { slug: "acme-inc" },
			issue: { url: "https://track.test/acme-inc/issue/ENG-1" },
		});
	});
});

const KEY_A = "YWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWE=";
const KEY_B = "YmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmI=";

function clearSecretKeys() {
	delete webhookSecretSettings.SECRETS_KEY;
	delete webhookSecretSettings.SECRETS_KEY_PREVIOUS;
}

async function restart(workspace: Workspace): Promise<Workspace> {
	await runInDurableObject(workspace, (_, state) => state.abort("restart")).catch(() => {});
	const fresh = env.WORKSPACE.get(workspace.id);
	await fresh.moveDigest();
	return fresh;
}

async function craftSealedSecret(
	keyScope: string,
	aadScope: string,
	keyId: string,
	plaintext: string,
): Promise<string> {
	const bytes = fromBase64(KEY_A);
	const hkdf = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]);
	const key = await crypto.subtle.deriveKey(
		{
			name: "HKDF",
			hash: "SHA-256",
			salt: new TextEncoder().encode("gateweave-track/webhook-secrets/v1"),
			info: new TextEncoder().encode(keyScope),
		},
		hkdf,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt"],
	);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aadScope) },
		key,
		new TextEncoder().encode(plaintext),
	);
	return `v1.${keyId}.${toBase64(iv)}.${toBase64(new Uint8Array(data))}`;
}

async function storedSecret(workspace: Workspace, webhookId: string) {
	return runInDurableObject(
		workspace,
		(_, state) =>
			drizzle(state.storage, { schema })
				.select({ secret: schema.webhooks.secret })
				.from(schema.webhooks)
				.where(eq(schema.webhooks.id, webhookId))
				.get()?.secret,
	);
}

describe("sealing signing secrets", () => {
	beforeEach(clearSecretKeys);
	afterEach(clearSecretKeys);

	it("stores createWebhook and rotateSecret secrets sealed, while deliveries verify", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const received = receiver();
		const workspace = await workspaceWithTeams();
		const created = await createHook(workspace);
		expect(created.secret.startsWith("whsec_")).toBe(true);
		expect(await storedSecret(workspace, created.webhook.id)).not.toBe(created.secret);
		expect(await storedSecret(workspace, created.webhook.id)).toMatch(/^v1\./);
		expect(ok(await workspace.webhooks(owner)).webhooks[0]?.secretStart).toBe(
			created.secret.slice(0, 10),
		);

		await createIssue(workspace, owner, "issue-sealed");
		await deliver(workspace);
		expect(
			new Verifier(created.secret).verify(received[0]?.body ?? "", received[0]?.headers ?? {}),
		).toBeTruthy();

		const rotated = ok(await workspace.rotateWebhookSecret(owner, created.webhook.id));
		expect(await storedSecret(workspace, created.webhook.id)).not.toBe(rotated);
		expect(await storedSecret(workspace, created.webhook.id)).toMatch(/^v1\./);
		expect(ok(await workspace.webhooks(owner)).webhooks[0]?.secretStart).toBe(rotated.slice(0, 10));
	});

	it("seals a plaintext row when the workspace object wakes", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		const created = await createHook(workspace);
		expect(await storedSecret(workspace, created.webhook.id)).toBe(created.secret);

		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const restarted = await restart(workspace);
		await restarted.webhooks(owner);
		expect(await storedSecret(restarted, created.webhook.id)).not.toBe(created.secret);
		expect(await storedSecret(restarted, created.webhook.id)).toMatch(/^v1\./);

		await createIssue(restarted, owner, "issue-wake");
		await deliver(restarted);
		expect(
			new Verifier(created.secret).verify(received[0]?.body ?? "", received[0]?.headers ?? {}),
		).toBeTruthy();
	});

	it("opens rows under the previous key and seals them under the current one", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const received = receiver();
		const workspace = await workspaceWithTeams();
		const created = await createHook(workspace);
		const before = await storedSecret(workspace, created.webhook.id);

		webhookSecretSettings.SECRETS_KEY = KEY_B;
		webhookSecretSettings.SECRETS_KEY_PREVIOUS = KEY_A;
		const resealed = await restart(workspace);
		await resealed.webhooks(owner);
		const after = await storedSecret(resealed, created.webhook.id);
		expect(after).toMatch(/^v1\./);
		expect(after).not.toBe(before);
		expect(after).not.toBe(created.secret);
		expect(sealedKeyId(after ?? "")).not.toBe(sealedKeyId(before ?? ""));

		await createIssue(resealed, owner, "issue-resealed");
		await deliver(resealed);
		expect(
			new Verifier(created.secret).verify(received[0]?.body ?? "", received[0]?.headers ?? {}),
		).toBeTruthy();
	});

	it("fails a delivery with a secret rotation message when no key opens the row", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		receiver();
		const workspace = await workspaceWithTeams();
		const created = await createHook(workspace);

		webhookSecretSettings.SECRETS_KEY = KEY_B;
		const unopened = await restart(workspace);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		await createIssue(unopened, owner, "issue-unopened");
		for (let attempt = 0; attempt < RETRY_DELAYS_MS.length + 1; attempt++) {
			await skipBackoff(unopened);
			await deliver(unopened);
		}

		const [delivery] = (await deliveries(unopened)).filter(
			(row) => row.webhookId === created.webhook.id,
		);
		expect(delivery?.status).toBe("failed");
		expect(delivery?.error).toBe(
			"The signing secret cannot be opened. Make a new secret for this webhook.",
		);
		expect(errors).toHaveBeenCalledWith(
			"webhook: signing secret could not be opened",
			expect.objectContaining({ deliveryId: delivery?.id }),
		);
	});

	it("binds seals to their workspace and never reuses an IV", async () => {
		const settings = { SECRETS_KEY: KEY_A };
		const first = await webhookSealer(settings, "w-one");
		const other = await webhookSealer(settings, "w-other");
		if (!first || !other) throw new Error("missing test sealer");
		const sealed = await first.seal("whsec_test-secret");
		const sealedAgain = await first.seal("whsec_test-secret");
		expect(sealedAgain).not.toBe(sealed);
		await expect(first.open(sealed)).resolves.toBe("whsec_test-secret");
		await expect(other.open(sealed)).rejects.toThrow("could not be opened");
		const exact = await craftSealedSecret("w-one", "w-one", first.currentId, "whsec_test-secret");
		await expect(first.open(exact)).resolves.toBe("whsec_test-secret");
		const noAad = await craftSealedSecret("w-one", "", first.currentId, "whsec_test-secret");
		await expect(first.open(noAad)).rejects.toThrow("could not be opened");
		const noScope = await craftSealedSecret("", "w-one", first.currentId, "whsec_test-secret");
		await expect(first.open(noScope)).rejects.toThrow("could not be opened");
	});

	it("refuses an invalid SECRETS_KEY instead of falling back to plaintext", async () => {
		await expect(webhookSealer({ SECRETS_KEY: "not base64!" }, "w-one")).rejects.toThrow(
			"SECRETS_KEY must be base64",
		);
		await expect(webhookSealer({ SECRETS_KEY: "YQ==" }, "w-one")).rejects.toThrow(
			"at least 32 bytes",
		);
	});

	it("refuses empty key settings as invalid, never as absent", async () => {
		await expect(webhookSealer({ SECRETS_KEY: "" }, "w-one")).rejects.toThrow("at least 32 bytes");
		await expect(
			webhookSealer({ SECRETS_KEY: KEY_A, SECRETS_KEY_PREVIOUS: "" }, "w-one"),
		).rejects.toThrow("at least 32 bytes");

		for (const [setting, settings] of [
			["SECRETS_KEY", { SECRETS_KEY: "" }],
			["SECRETS_KEY_PREVIOUS", { SECRETS_KEY: KEY_A, SECRETS_KEY_PREVIOUS: "" }],
		] as const) {
			clearSecretKeys();
			Object.assign(webhookSecretSettings, settings);
			const workspace = freshWorkspace();
			expect(
				await workspace.createWebhook(owner, link, {
					url: HOOK_URL,
					events: ["issue.created"],
					teamId: null,
					agentId: null,
				}),
			).toMatchObject({ ok: false, reason: "invalid", message: `${setting} is invalid` });
		}
	});

	it("refuses a previous key without a current one as an incomplete rotation", async () => {
		await expect(webhookSealer({ SECRETS_KEY_PREVIOUS: KEY_A }, "w-one")).rejects.toThrow(
			"SECRETS_KEY is unset",
		);

		webhookSecretSettings.SECRETS_KEY_PREVIOUS = KEY_A;
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const workspace = freshWorkspace();
		expect(workspace.snapshot(owner)).toBeTruthy();
		expect(
			await workspace.createWebhook(owner, link, {
				url: HOOK_URL,
				events: ["issue.created"],
				teamId: null,
				agentId: null,
			}),
		).toMatchObject({
			ok: false,
			reason: "invalid",
			message: "SECRETS_KEY_PREVIOUS is invalid",
		});
		expect(errors).toHaveBeenCalledWith(
			"webhook secrets: sealing key invalid; webhook operations unavailable",
			{ setting: "SECRETS_KEY_PREVIOUS" },
		);
		vi.restoreAllMocks();
	});

	it("keeps sealing optional only while both settings are absent", async () => {
		expect(await webhookSealer({}, "w-one")).toBeNull();
		const workspace = freshWorkspace();
		const created = ok(
			await workspace.createWebhook(owner, link, {
				url: HOOK_URL,
				events: ["issue.created"],
				teamId: null,
				agentId: null,
			}),
		);
		expect(await storedSecret(workspace, created.webhook.id)).toBe(created.secret);
	});

	it("keeps reads and writes available with an invalid sealing key", async () => {
		for (const [setting, settings] of [
			["SECRETS_KEY", { SECRETS_KEY: "YQ==" }],
			["SECRETS_KEY_PREVIOUS", { SECRETS_KEY: KEY_A, SECRETS_KEY_PREVIOUS: "YQ==" }],
		] as const) {
			clearSecretKeys();
			Object.assign(webhookSecretSettings, settings);
			const errors = vi.spyOn(console, "error").mockImplementation(() => {});
			const workspace = freshWorkspace();
			expect(workspace.snapshot(owner)).toBeTruthy();
			await mutate(workspace, owner, {
				name: "team.create",
				args: { id: `team-${setting}`, key: "ENG", name: "Engineering" },
			});
			expect(
				await workspace.createWebhook(owner, link, {
					url: HOOK_URL,
					events: ["issue.created"],
					teamId: null,
					agentId: null,
				}),
			).toMatchObject({ ok: false, reason: "invalid", message: `${setting} is invalid` });
			expect(errors).toHaveBeenCalledWith(
				"webhook secrets: sealing key invalid; webhook operations unavailable",
				{ setting },
			);
			vi.restoreAllMocks();
		}
	});

	it("leaves deliveries pending when the sealing key is invalid", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		receiver();
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		webhookSecretSettings.SECRETS_KEY = "YQ==";
		const broken = await restart(workspace);
		expect(broken.snapshot(owner)).toBeTruthy();
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});

		await createIssue(broken, owner, "issue-invalid-key");
		await runDurableObjectAlarm(broken);
		await vi.waitFor(async () => {
			const [delivery] = await deliveries(broken);
			if (!delivery) throw new Error("delivery missing");
			expect(delivery.status).toBe("pending");
		});
		const [delivery] = await deliveries(broken);
		expect(delivery?.error).toBeNull();
		expect(errors).toHaveBeenCalledWith(
			"webhook: deliveries left pending; signing secrets unavailable",
			{ reason: "SECRETS_KEY is invalid" },
		);
	});

	it("notes the webhook step when the sealing secret cannot be read, not for a dead receiver", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		receiver(() => 500);
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		const notes: boolean[] = [];
		const watch = (target: Workspace) =>
			runInDurableObject(target, (instance) => {
				const hook = instance as unknown as {
					noteAlarmStep(step: string, failing: boolean): Promise<void>;
				};
				vi.spyOn(hook, "noteAlarmStep").mockImplementation(async (step, failing) => {
					if (step === "webhooks") notes.push(failing);
				});
			});
		const runDue = async (target: Workspace) => {
			await runInDurableObject(target, (_, state) => {
				drizzle(state.storage, { schema }).run(
					sql`update webhook_deliveries set next_attempt_at = 0 where status = 'pending'`,
				);
				return state.storage.setAlarm(Date.now() + 60_000);
			});
			await runDurableObjectAlarm(target);
		};
		vi.spyOn(console, "error").mockImplementation(() => {});
		await watch(workspace);
		await createIssue(workspace, owner, "issue-dead-receiver");
		for (let i = 0; i < 3; i++) await runDue(workspace);
		expect(notes).toEqual([]);

		webhookSecretSettings.SECRETS_KEY = "YQ==";
		const broken = await restart(workspace);
		await watch(broken);
		for (let i = 0; i < 3; i++) await runDue(broken);
		await vi.waitFor(() => expect(notes).toContain(true));
	});

	it("refuses to seal for an unnamed workspace object", async () => {
		await expect(webhookSealer({ SECRETS_KEY: KEY_A }, undefined)).rejects.toThrow(
			"named workspace",
		);
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const unnamed = env.WORKSPACE.get(env.WORKSPACE.newUniqueId());
		expect(await unnamed.snapshot(owner)).toBeTruthy();
		await mutate(unnamed, owner, {
			name: "team.create",
			args: { id: "team-unnamed", key: "ENG", name: "Engineering" },
		});
		await expect(createHook(unnamed)).rejects.toThrow("named workspace");
	});

	it("runs the rest of an unnamed object's alarm, skipping only delivery", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const unnamed = env.WORKSPACE.get(env.WORKSPACE.newUniqueId());
		const now = Date.now();
		await runInDurableObject(unnamed, (_, state) => {
			const db = drizzle(state.storage, { schema });
			db.insert(schema.webhooks)
				.values({
					id: "hook-unnamed-alarm",
					url: HOOK_URL,
					events: ["issue.created"],
					teamId: null,
					agentId: null,
					secret: "whsec_seeded",
					secretStart: "whsec_see",
					active: true,
					createdAt: now,
					updatedAt: now,
				})
				.run();
			db.insert(schema.webhookDeliveries)
				.values({
					id: "delivery-unnamed-alarm",
					webhookId: "hook-unnamed-alarm",
					event: "issue.created",
					payload: "{}",
					status: "pending",
					attempts: 0,
					nextAttemptAt: 0,
					createdAt: now,
					updatedAt: now,
				})
				.run();
		});
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});

		await runDurableObjectAlarm(unnamed);

		// Only the delivery is skipped: it is still pending, unattempted, while the alarm
		// finished the rest of its round and set the next one.
		const [delivery] = await runInDurableObject(unnamed, (_, state) =>
			drizzle(state.storage, { schema }).select().from(schema.webhookDeliveries).all(),
		);
		expect(delivery).toMatchObject({ status: "pending", attempts: 0, error: null });
		expect(errors).toHaveBeenCalledWith(
			"webhook: deliveries left pending; signing secrets unavailable",
			{ reason: "Webhook secrets need a named workspace" },
		);
		const nextAlarm = await runInDurableObject(unnamed, (_, state) => state.storage.getAlarm());
		expect(nextAlarm).not.toBeNull();
	});

	it("refuses to rotate a webhook secret while the sealing key is invalid", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const workspace = await workspaceWithTeams();
		const hook = await createHook(workspace);
		webhookSecretSettings.SECRETS_KEY = "YQ==";
		const broken = await restart(workspace);
		const rotated = await broken.rotateWebhookSecret(owner, hook.webhook.id);
		expect(rotated).toMatchObject({
			ok: false,
			reason: "invalid",
			message: "SECRETS_KEY is invalid",
		});
		// A stranger is refused before the key's health is even looked at.
		expect(await broken.rotateWebhookSecret(alice, hook.webhook.id)).toMatchObject({
			ok: false,
			reason: "forbidden",
		});
	});

	it("checks rights before the key's health when creating a webhook", async () => {
		webhookSecretSettings.SECRETS_KEY = "YQ==";
		const workspace = await workspaceWithTeams();
		const input = {
			url: HOOK_URL,
			events: ["issue.created" as const],
			teamId: null,
			agentId: null,
		};
		expect(await workspace.createWebhook(alice, link, input)).toMatchObject({
			ok: false,
			reason: "forbidden",
		});
		expect(await workspace.createWebhook(owner, link, input)).toMatchObject({
			ok: false,
			reason: "invalid",
			message: "SECRETS_KEY is invalid",
		});
	});

	it("keeps plaintext behavior unchanged without SECRETS_KEY", async () => {
		const workspace = await workspaceWithTeams();
		const created = await createHook(workspace);
		expect(await storedSecret(workspace, created.webhook.id)).toBe(created.secret);
		expect(ok(await workspace.webhooks(owner)).webhooks[0]?.secretStart).toBe(
			created.secret.slice(0, 10),
		);
	});
});

describe("taking back a connection", () => {
	it("removes every webhook of one agent and no one else's, and says so in the log", async () => {
		receiver();
		const workspace = await workspaceWithTeams();
		await workspace.syncMember(triage);
		const other: MemberProfile = { ...triage, id: "agent-other", email: "other@agents.invalid" };
		await workspace.syncMember(other);
		const first = await createHook(workspace, { agentId: triage.id });
		const second = await createHook(workspace, { url: hookUrl("second"), agentId: triage.id });
		const others = await createHook(workspace, { url: hookUrl("other"), agentId: other.id });
		const everyone = await createHook(workspace, { url: hookUrl("everyone") });

		expect(await workspace.removeConnectedWebhooksOf(triage.id)).toBe(2);
		const left = ok(await workspace.webhooks(owner)).webhooks.map((hook) => hook.id);
		expect(left.sort()).toEqual([others.webhook.id, everyone.webhook.id].sort());
		expect(left).not.toContain(first.webhook.id);
		expect(left).not.toContain(second.webhook.id);
		// Safe to repeat, and a malformed id removes nothing.
		expect(await workspace.removeConnectedWebhooksOf(triage.id)).toBe(0);
		expect(await workspace.removeConnectedWebhooksOf("")).toBe(0);

		const log = ok(await workspace.auditLog(owner, {})).events.filter(
			(event) => event.action === "webhook.deleted",
		);
		expect(log).toHaveLength(2);
		expect(log.every((event) => event.actorId === null)).toBe(true);
	});
});

describe("the sends a workspace has in an hour", () => {
	const spend = (workspace: Workspace, sent: number, since = Date.now()) =>
		runInDurableObject(workspace, (_, state) =>
			state.storage.kv.put("webhook_sends", { since, sent }),
		);

	it("puts off what is over, drops nothing, and sends it in the next hour", async () => {
		const received = receiver();
		const workspace = await workspaceWithTeams();
		await createHook(workspace);
		await spend(workspace, MAX_WEBHOOK_SENDS_PER_HOUR);
		const before = Date.now();
		await createIssue(workspace, owner, "issue-1");
		await vi.waitFor(async () => {
			await runDurableObjectAlarm(workspace);
			expect((await deliveries(workspace))[0]?.error).toMatch(/^Waiting: /);
		});

		expect(received).toHaveLength(0);
		const [waiting] = await deliveries(workspace);
		expect(waiting).toMatchObject({ status: "pending", attempts: 0 });
		expect(waiting?.nextAttemptAt).toBeGreaterThan(before + 59 * 60 * 1000);

		await spend(workspace, MAX_WEBHOOK_SENDS_PER_HOUR, Date.now() - 60 * 60 * 1000);
		// The hour is over: what was put off is due.
		await runInDurableObject(workspace, (_, state) => {
			drizzle(state.storage, { schema })
				.update(schema.webhookDeliveries)
				.set({ nextAttemptAt: 0 })
				.run();
		});
		await deliver(workspace);
		expect(received).toHaveLength(1);
		expect(await deliveries(workspace)).toMatchObject([{ status: "delivered", error: null }]);
	});

	it("sends up to the number and no further", async () => {
		const workspace = await workspaceWithTeams();
		const alarm = await holdAlarm(workspace);
		await createHook(workspace);
		await createIssue(workspace, owner, "issue-1");
		await createIssue(workspace, owner, "issue-2");

		await runInDurableObject(workspace, (_, state) => {
			const db = drizzle(state.storage, { schema });
			const { kv } = state.storage;
			kv.put("webhook_sends", { since: Date.now(), sent: MAX_WEBHOOK_SENDS_PER_HOUR - 1 });
			expect(claimDue(db, Date.now(), kv)).toHaveLength(1);
			expect(claimDue(db, Date.now(), kv)).toHaveLength(0);
		});
		alarm.mockRestore();
	});
});
