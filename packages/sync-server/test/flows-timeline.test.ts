import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CALLS_PER_MINUTE, type MutationInput } from "@gateweave/track-protocol";
import { expect, it } from "vitest";
import { type MemberProfile, moveWorkspace } from "../src";
import type { FlowsTarget } from "../src/flows-contract";
import { freshWorkspace } from "./client";

const owner: MemberProfile = {
	id: "owner",
	name: "Owner",
	role: "owner",
	email: "owner@example.test",
	image: null,
};
const keyId = "fixture-key";
const base = "https://track.test/fixture";
const digest = "a".repeat(64);
const witness = { kind: "provider_confirmed", ref: "fixture-receiver-17" };
const link = (releaseKey: string) => ({
	kind: "release_link",
	releaseKey,
	agentsWorkspaceId: "fixture-agents",
	agentsRunId: "fixture-run",
	flowRevision: "flow-r17",
	signedSourceDigest: digest,
});
const growth = (releaseKey: string, sequence: number, state: string) => ({
	kind: "growth_transition",
	releaseKey,
	transitionId: `transition-${sequence}`,
	sequence,
	state,
});

async function setup() {
	const ws = freshWorkspace();
	await ws.syncMember(owner);
	const mutate = async (input: MutationInput) =>
		expect(await ws.mutate(owner, "flows-test", crypto.randomUUID(), input)).toMatchObject({
			ok: true,
		});
	for (const id of ["release", "other"])
		await mutate({ name: "team.create", args: { id, key: id.toUpperCase(), name: id } });
	for (const id of ["first", "second"])
		await mutate({
			name: "issue.create",
			args: { id, teamId: "release", title: id, status: "done", sortOrder: "a0" },
		});
	async function source(teamId: string, name: string) {
		const made = await ws.manageSource(owner.id, {
			kind: "create",
			input: {
				teamId,
				name,
				product: "other",
				linkOrigins: [],
				lowestSeverity: "high",
				closeWhenCleared: false,
			},
		});
		if (!made.ok) throw new Error(made.message);
		return made.value.id;
	}
	async function target(issueId: string, version: string): Promise<FlowsTarget> {
		return {
			issueId,
			releaseKey: `release:gateweave-fixture/mmo-71@${version}:linkedin`,
			agentsSourceId: await source("release", `Agents ${issueId}`),
			growthSourceId: await source("release", `Growth ${issueId}`),
		};
	}
	const a = await target("first", "v1.2.3-rc1");
	const b = await target("second", "v1.2.4");
	const write = (to: FlowsTarget, sourceId: string, body: unknown, key = keyId) =>
		ws.flowsSourceEvent(sourceId, key, to, JSON.stringify(body));
	const agents = (to: FlowsTarget, body = link(to.releaseKey)) =>
		write(to, to.agentsSourceId, body);
	const report = (to: FlowsTarget, sequence: number, state: string) =>
		write(to, to.growthSourceId, growth(to.releaseKey, sequence, state));
	const read = (to: FlowsTarget) => ws.flowsTimeline(owner.id, to.issueId, to.releaseKey);
	return { ws, mutate, source, a, b, write, agents, report, read };
}

it("pins each release and appends canonical Growth history across replays and a Workerd restart", async () => {
	const { ws, a, b, agents, report, write, read } = await setup();
	const before = await ws.snapshot(owner);
	expect(await report(a, 1, "waiting")).toEqual({ status: 409 });
	expect(await agents(a, { ...link(a.releaseKey), agentsRunId: "unsafe/path@tag" })).toEqual({
		status: 400,
	});
	for (const to of [a, b]) {
		expect(await agents(to)).toEqual({ status: 200 });
		expect(await agents(to)).toEqual({ status: 200 });
	}
	for (const patch of [
		{ agentsWorkspaceId: "different-workspace" },
		{ agentsRunId: "different-run" },
		{ flowRevision: "different-revision" },
		{ signedSourceDigest: "b".repeat(64) },
	])
		expect(await agents(a, { ...link(a.releaseKey), ...patch })).toEqual({ status: 409 });
	expect(await agents({ ...a, issueId: b.issueId })).toEqual({ status: 409 });
	expect(await agents({ ...a, releaseKey: "remapped" })).toEqual({ status: 409 });
	expect(await agents({ ...a, growthSourceId: b.growthSourceId })).toEqual({ status: 409 });
	expect(await write(a, a.growthSourceId, growth(b.releaseKey, 1, "waiting"))).toEqual({
		status: 409,
	});
	expect(await report(a, 1, "waiting")).toEqual({ status: 200 });
	expect(await report(a, 1, "waiting")).toEqual({ status: 200 });
	expect(await report(b, 2, "failed")).toEqual({ status: 200 });
	expect(await report(b, 1, "rejected")).toEqual({ status: 200 });
	expect(await read(b)).toEqual({
		linked: true,
		earlier: false,
		transitions: [
			{ sequence: 1, state: "rejected" },
			{ sequence: 2, state: "failed" },
		],
	});
	expect((await read(a))?.transitions).toEqual([{ sequence: 1, state: "waiting" }]);
	expect(await report(a, 3, "sent")).toEqual({ status: 400 });
	const sent = { ...growth(a.releaseKey, 3, "sent"), evidence: witness };
	expect(
		await write(a, a.growthSourceId, { ...sent, evidence: { ...witness, kind: "run_passed" } }),
	).toEqual({ status: 400 });
	expect(await write(a, a.growthSourceId, sent)).toEqual({ status: 200 });
	expect(await report(a, 2, "unknown")).toEqual({ status: 200 });
	expect(await write(a, a.growthSourceId, sent)).toEqual({ status: 200 });
	for (const conflict of [
		{ ...sent, evidence: { ...witness, ref: "different-witness" } },
		{ ...sent, sequence: 4 },
		{ ...sent, transitionId: "different-transition" },
		growth(a.releaseKey, 1, "failed"),
	])
		expect(await write(a, a.growthSourceId, conflict)).toEqual({ status: 409 });
	expect(await ws.snapshot(owner)).toEqual(before);

	await expect(
		runInDurableObject(ws, (_, state) => state.abort("Restart Flows fixture")),
	).rejects.toThrow();
	const restarted = env.WORKSPACE.get(ws.id);
	expect(await restarted.flowsTimeline(owner.id, a.issueId, a.releaseKey)).toEqual({
		linked: true,
		earlier: false,
		transitions: [
			{ sequence: 1, state: "waiting" },
			{ sequence: 2, state: "unknown" },
			{ sequence: 3, state: "sent" },
		],
	});
	expect(
		await restarted.flowsSourceEvent(
			a.agentsSourceId,
			keyId,
			a,
			JSON.stringify(link(a.releaseKey)),
		),
	).toEqual({ status: 200 });
	expect(
		await restarted.flowsSourceEvent(a.growthSourceId, keyId, a, JSON.stringify(sent)),
	).toEqual({ status: 200 });
});

it("requires the exact bound role, a current source and an eligible issue on its team", async () => {
	const { ws, a, b, source, agents, write, report, read, mutate } = await setup();
	const wrongTeam = await source("other", "Other team");
	expect(await write(a, a.growthSourceId, link(a.releaseKey))).toEqual({ status: 404 });
	expect(await write(a, b.agentsSourceId, link(a.releaseKey))).toEqual({ status: 404 });
	expect(await write(a, "missing", link(a.releaseKey))).toEqual({ status: 404 });
	expect(await write({ ...a, agentsSourceId: wrongTeam }, wrongTeam, link(a.releaseKey))).toEqual({
		status: 404,
	});
	expect(await write({ ...a, issueId: "missing" }, a.agentsSourceId, link(a.releaseKey))).toEqual({
		status: 404,
	});
	expect(await ws.removeConnectedSource(a.agentsSourceId, "fixture-key:claim")).toBe("sealed");
	expect(await agents(a)).toEqual({ status: 503 });
	await ws.releaseConnectedSource(a.agentsSourceId, "fixture-key:claim");
	expect(
		await ws.manageSource(owner.id, { kind: "pause", id: a.agentsSourceId, paused: true }),
	).toMatchObject({ ok: true });
	expect(await agents(a)).toEqual({ status: 404 });
	expect(
		await ws.manageSource(owner.id, { kind: "pause", id: a.agentsSourceId, paused: false }),
	).toMatchObject({ ok: true });
	expect(
		await ws.revokeSourceKey(owner.id, {
			kind: "prepareRevoke",
			id: a.agentsSourceId,
			keyId,
			listed: true,
		}),
	).toMatchObject({ ok: true });
	expect(await agents(a)).toEqual({ status: 404 });
	expect(
		await write(a, a.agentsSourceId, { ...link(a.releaseKey), issueId: b.issueId }, "rotated"),
	).toEqual({ status: 400 });
	expect(
		await write(
			a,
			a.agentsSourceId,
			{ ...link(a.releaseKey), signedSourceDigest: "a".repeat(2050) },
			"rotated",
		),
	).toEqual({ status: 400 });
	expect(await write(a, a.agentsSourceId, link(a.releaseKey), "rotated")).toEqual({ status: 200 });
	expect(await ws.flowsTimeline("stranger", a.issueId, a.releaseKey)).toBeNull();
	expect(await ws.flowsTimeline(owner.id, b.issueId, a.releaseKey)).toMatchObject({
		linked: false,
	});
	await mutate({ name: "issue.archive", args: { id: a.issueId, archived: true } });
	expect(await report(a, 1, "waiting")).toEqual({ status: 404 });
	expect(await read(a)).toBeNull();
	await mutate({ name: "issue.archive", args: { id: a.issueId, archived: false } });
	await runInDurableObject(
		ws,
		(_, state) => void state.storage.sql.exec("update issues set intake=1 where id=?", a.issueId),
	);
	expect(await report(a, 1, "waiting")).toEqual({ status: 404 });
	expect(await read(a)).toBeNull();
	await runInDurableObject(ws, (_, state) => {
		state.storage.sql.exec("update issues set intake=0 where id=?", a.issueId);
		state.storage.sql.exec("insert into outbound_excluded_issues (issue_id) values (?)", a.issueId);
	});
	expect(await report(a, 1, "waiting")).toEqual({ status: 404 });
	expect(await read(a)).toBeNull();
	await mutate({ name: "issue.delete", args: { id: b.issueId } });
	expect(await agents(b)).toEqual({ status: 404 });
	expect(await read(b)).toBeNull();
});

it("rolls back evidence on write failure, refuses floods without filing, and moves the private history", async () => {
	const { ws, a, agents, report, read } = await setup();
	expect(await agents(a)).toEqual({ status: 200 });
	expect(await report(a, 1, "waiting")).toEqual({ status: 200 });
	await runInDurableObject(
		ws,
		(_, state) =>
			void state.storage.sql.exec(
				"create trigger flows_fixture_failure before update of usage on sources begin select raise(abort,'fixture write failure'); end",
			),
	);
	await runInDurableObject(ws, (object) => {
		expect(() =>
			object.flowsSourceEvent(
				a.growthSourceId,
				keyId,
				a,
				JSON.stringify(growth(a.releaseKey, 2, "unknown")),
			),
		).toThrow("fixture write failure");
	});
	expect((await read(a))?.transitions).toEqual([{ sequence: 1, state: "waiting" }]);
	await runInDurableObject(
		ws,
		(_, state) => void state.storage.sql.exec("drop trigger flows_fixture_failure"),
	);
	expect(await report(a, 2, "unknown")).toEqual({ status: 200 });
	const before = await ws.snapshot(owner);
	await runInDurableObject(
		ws,
		(_, state) =>
			void state.storage.sql.exec(
				"update sources set call_times=? where id=?",
				JSON.stringify(Array(CALLS_PER_MINUTE).fill(Date.now())),
				a.growthSourceId,
			),
	);
	expect(await report(a, 3, "failed")).toMatchObject({ status: 429 });
	expect(await ws.snapshot(owner)).toEqual(before);

	const expected = await read(a);
	const copy = freshWorkspace();
	await moveWorkspace(ws, copy, { label: "flows-test-copy", record: async () => {} });
	expect(await read(a)).toBeNull();
	expect(await report(a, 3, "failed")).toEqual({ status: 503 });
	expect(await copy.flowsTimeline(owner.id, a.issueId, a.releaseKey)).toEqual(expected);
});

it("keeps generic events and Flows evidence on their respective paths", async () => {
	const { ws, a, write, read } = await setup();
	expect(
		await ws.sourceEvent(a.agentsSourceId, keyId, JSON.stringify(link(a.releaseKey)), base),
	).toEqual({ status: 400 });
	const alert = {
		key: "fixture-alert",
		state: "open",
		title: "Fixture alert",
		severity: "high",
		sentAt: new Date().toISOString(),
	};
	expect(await write(a, a.agentsSourceId, alert)).toEqual({ status: 400 });
	expect(await ws.sourceEvent(a.agentsSourceId, keyId, JSON.stringify(alert), base)).toMatchObject({
		status: 200,
		answer: { filed: true },
	});
	expect(await read(a)).toEqual({ linked: false, earlier: false, transitions: [] });
});

it("requires the current key generation when a bound source has been restored", async () => {
	const { ws, a, write } = await setup();
	const id = `import-${"a".repeat(32)}`;
	expect(
		await ws.restoreSource(owner.id, {
			exportedAt: new Date().toISOString(),
			source: {
				id,
				teamId: "release",
				name: "Restored fixture",
				product: "other",
				assigneeId: null,
				linkOrigins: [],
				lowestSeverity: "high",
				closeWhenCleared: false,
			},
			signals: [],
		}),
	).toMatchObject({ ok: true });
	expect(await ws.manageSource(owner.id, { kind: "pause", id, paused: false })).toMatchObject({
		ok: true,
	});
	const sources = await ws.sourcesForAdmin(owner.id);
	const generation = sources.ok && sources.value.find((source) => source.id === id)?.generation;
	if (!generation) throw new Error("Missing restore generation");
	const target = { ...a, agentsSourceId: id };
	expect(await write(target, id, link(a.releaseKey), "old-generation-key")).toEqual({
		status: 404,
	});
	expect(await write(target, id, link(a.releaseKey), `${generation}-current`)).toEqual({
		status: 200,
	});
});

it("bounds the projection while retaining the identities of earlier reports", async () => {
	const { a, agents, report, read } = await setup();
	expect(await agents(a)).toEqual({ status: 200 });
	for (let sequence = 34; sequence > 0; sequence--)
		expect(await report(a, sequence, "waiting")).toEqual({ status: 200 });
	expect(await read(a)).toEqual({
		linked: true,
		earlier: true,
		transitions: Array.from({ length: 32 }, (_, i) => ({ sequence: i + 3, state: "waiting" })),
	});
	expect(await report(a, 1, "waiting")).toEqual({ status: 200 });
	expect(await report(a, 1, "failed")).toEqual({ status: 409 });
});
