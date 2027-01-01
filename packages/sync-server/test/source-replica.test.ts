import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { Signal, Source } from "@gateweave/track-protocol";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { expect, it } from "vitest";
import migrations from "../drizzle/migrations";
import * as schema from "../src/db/schema";
import { freshWorkspace } from "./client";

const owner = {
	id: "admin",
	role: "owner",
	name: "Owner",
	email: "owner@example.org",
	image: null,
} as const;
async function withTeam() {
	const workspace = freshWorkspace();
	await workspace.syncMember(owner);
	expect(
		await workspace.mutate(owner, "browser", "team", {
			name: "team.create",
			args: { id: "eng", key: "ENG", name: "Engineering" },
		}),
	).toMatchObject({ ok: true });
	return workspace;
}

const source: Source = {
	id: "guard1",
	name: "Guard",
	product: "guard",
	teamId: "eng",
	assigneeId: null,
	lowestSeverity: "high",
	closeWhenCleared: false,
	linkOrigins: ["https://guard.example.org"],
	paused: false,
	lastHeardAt: 100,
};
const signal: Signal = {
	id: "first",
	sourceId: source.id,
	kind: "alert",
	key: "main",
	type: null,
	subject: null,
	severity: "high",
	state: "open",
	url: null,
	issueId: null,
	reopens: 0,
	firstAt: 100,
	changedAt: 100,
	progress: null,
	startedAt: null,
	endedAt: null,
	executor: null,
	agentName: null,
	waitReason: null,
	waitDetail: null,
	lastContactAt: null,
	attemptNo: null,
	repository: null,
};
async function populated() {
	const workspace = await withTeam();
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		db.insert(schema.sources)
			.values({
				...source,
				callTimes: [100],
				lastRefusedAt: 99,
				usage: [{ at: 100, bytes: 40, filed: false, assigned: false, reopened: null }],
			})
			.run();
		db.insert(schema.signals)
			.values({ ...signal, lastSentAt: 99 })
			.run();
	});
	return workspace.snapshot(owner);
}

it("R13: the replica contains exactly the signal fields, without its event text or ordering stamp", async () => {
	expect((await populated()).signals).toEqual([signal]);
});
it("R32: the replica contains the source configuration and last-heard time without private accounting", async () => {
	expect((await populated()).sources).toEqual([source]);
});
it("R50: a workspace with no source has no signal, source actor or inbox item", async () => {
	const workspace = await withTeam();
	const snapshot = await workspace.snapshot(owner);
	expect(snapshot.sources).toEqual([]);
	expect(snapshot.signals).toEqual([]);
	expect(snapshot.members.map(({ id }) => id)).toEqual([owner.id]);
	expect(snapshot.inbox).toEqual([]);
	expect(snapshot.activities).toEqual([]);
});
it("R52: sources and scoped work migrations preserve a populated workspace", async () => {
	const workspace = await withTeam();
	expect(
		await workspace.mutate(owner, "browser", "issue", {
			name: "issue.create",
			args: { id: "work", teamId: "eng", title: "Existing work", sortOrder: "a0" },
		}),
	).toMatchObject({ ok: true });
	expect(
		await workspace.mutate(owner, "browser", "legacy-comment", {
			name: "comment.create",
			args: { id: "original-note", issueId: "work", body: "Existing note" },
		}),
	).toMatchObject({ ok: true });
	const before = await workspace.snapshot(owner);
	const entry = migrations.journal.entries.find((row) => row.tag === "0033_sources_signals");
	if (!entry) throw new Error("Missing sources migration");
	await runInDurableObject(workspace, async (_, state) => {
		const db = drizzle(state.storage, { schema });
		const tables = () =>
			db.all<{ name: string; sql: string }>(
				sql`select name, sql from sqlite_master where type='table' order by name`,
			);
		const activityTable = tables().find(({ name }) => name === "activities");
		const webhookTable = tables().find(({ name }) => name === "webhooks");
		const requesterTable = tables().find(({ name }) => name === "requesters");
		const teamsTable = tables().find(({ name }) => name === "teams");
		const commentsTable = tables().find(({ name }) => name === "comments");
		const pullRequestsTable = tables().find(({ name }) => name === "pull_requests");
		const oplogTable = tables().find(({ name }) => name === "oplog");
		db.run(sql`drop table panel_seats`);
		db.run(sql`drop table panels`);
		db.run(sql`drop table work_run_attempts`);
		db.run(sql`drop table work_run_requests`);
		db.run(sql`drop table signals`);
		db.run(sql`drop table sources`);
		db.run(sql`drop table agent_issue_edits`);
		db.run(sql`drop table rule_logs`);
		db.run(sql`drop table rules`);
		db.run(sql`alter table activities drop column undo`);
		db.run(sql`alter table webhooks drop column secret_start`);
		db.run(sql`drop index requesters_reply_key_hash_idx`);
		db.run(sql`alter table requesters drop column reply_key_hash`);
		db.run(sql`drop index teams_intake_form_key_hash_idx`);
		db.run(sql`drop index teams_intake_email_key_hash_idx`);
		db.run(sql`alter table teams drop column intake_form_key_hash`);
		db.run(sql`alter table teams drop column intake_email_key_hash`);
		db.run(sql`drop table feedback_receipts`);
		db.run(sql`drop table feedback_grants`);
		db.run(sql`drop table outbound_excluded_issues`);
		db.run(sql`drop index comments_routed_idx`);
		db.run(sql`alter table comments drop column routing`);
		db.run(sql`alter table comments drop column via`);
		db.run(sql`alter table comments drop column closed_at`);
		db.run(sql`alter table oplog drop column quiet`);
		db.run(sql`alter table comments drop column idempotency_fingerprint`);
		db.run(sql`drop table flows_transitions`);
		db.run(sql`drop table flows_release_links`);
		db.run(sql`drop table issue_approvals`);
		db.run(sql`drop table hold_state`);
		db.run(sql`drop table holds`);
		db.run(sql`alter table pull_requests drop column revision`);
		db.run(sql`alter table teams drop column time_zone`);
		db.run(sql`drop table status_boards`);
		db.run(sql`delete from __drizzle_migrations where created_at >= ${entry.when}`);
		const altered = [
			"activities",
			"webhooks",
			"requesters",
			"teams",
			"comments",
			"pull_requests",
			"oplog",
		];
		const previous = tables().filter(({ name }) => !altered.includes(name));
		await migrate(db, migrations);
		const current = tables();
		const added = [
			"agent_issue_edits",
			"feedback_grants",
			"feedback_receipts",
			"flows_release_links",
			"flows_transitions",
			"hold_state",
			"holds",
			"issue_approvals",
			"outbound_excluded_issues",
			"panel_seats",
			"panels",
			"rule_logs",
			"rules",
			"sources",
			"signals",
			"status_boards",
			"work_run_attempts",
			"work_run_requests",
		];
		expect(current.filter(({ name }) => !altered.includes(name) && !added.includes(name))).toEqual(
			previous,
		);
		expect(current.find(({ name }) => name === "activities")).toEqual(activityTable);
		expect(current.find(({ name }) => name === "webhooks")).toEqual(webhookTable);
		expect(current.find(({ name }) => name === "requesters")).toEqual(requesterTable);
		expect(current.find(({ name }) => name === "teams")).toEqual(teamsTable);
		expect(current.find(({ name }) => name === "comments")).toEqual(commentsTable);
		expect(current.find(({ name }) => name === "pull_requests")).toEqual(pullRequestsTable);
		expect(current.find(({ name }) => name === "oplog")).toEqual(oplogTable);
		expect(
			current
				.filter(({ name }) => added.includes(name))
				.map(({ name }) => name)
				.sort(),
		).toEqual(added.sort());
	});
	expect(await workspace.snapshot(owner)).toEqual(before);
});

it("WEB-86: attempts claimed before numbering get their number, and other runs keep none", async () => {
	const workspace = await withTeam();
	expect(
		await workspace.mutate(owner, "browser", "issue", {
			name: "issue.create",
			args: { id: "work", teamId: "eng", title: "Runner work", sortOrder: "a0" },
		}),
	).toMatchObject({ ok: true });
	const entry = migrations.journal.entries.find(
		(row) => row.tag === "0038_number_existing_attempts",
	);
	if (!entry) throw new Error("Missing attempt numbering migration");
	const run = {
		...signal,
		kind: "run" as const,
		severity: "unknown" as const,
		state: "passed" as const,
	};
	await runInDurableObject(workspace, async (_, state) => {
		const db = drizzle(state.storage, { schema });
		db.insert(schema.sources).values(source).run();
		// As an attempt claimed before 0037 was stored: its number only on the attempt row.
		for (const [id, key] of [
			["attempt-a", "attempt-a"],
			["attempt-b", "attempt-b"],
			["product-run", "deploy-7"],
		] as const) {
			db.insert(schema.signals)
				.values({ ...run, id, key, issueId: "work", lastSentAt: 99 })
				.run();
		}
		db.insert(schema.workRunRequests)
			.values({
				id: "request",
				issueId: "work",
				assignmentVersion: 1,
				runnerId: "runner",
				repository: "acme/site",
				sourceId: source.id,
				lastAttemptId: "attempt-b",
				attempts: 2,
			})
			.run();
		for (const [id, attemptNo] of [
			["attempt-a", 1],
			["attempt-b", 2],
		] as const) {
			db.insert(schema.workRunAttempts)
				.values({ id, requestId: "request", claimId: id, tokenHash: "hash", attemptNo })
				.run();
		}
		// Rewinding to 0038 runs 0039 again, which adds the repository column.
		db.run(sql`alter table signals drop column repository`);
		db.run(sql`alter table signals drop column agent_reopens`);
		db.run(sql`alter table signals drop column assign_stamp`);
		db.run(sql`drop table panel_seats`);
		db.run(sql`drop table panels`);
		db.run(sql`drop table agent_issue_edits`);
		db.run(sql`drop table rule_logs`);
		db.run(sql`drop table rules`);
		db.run(sql`alter table activities drop column undo`);
		db.run(sql`alter table webhooks drop column secret_start`);
		db.run(sql`drop index requesters_reply_key_hash_idx`);
		db.run(sql`alter table requesters drop column reply_key_hash`);
		db.run(sql`drop index teams_intake_form_key_hash_idx`);
		db.run(sql`drop index teams_intake_email_key_hash_idx`);
		db.run(sql`alter table teams drop column intake_form_key_hash`);
		db.run(sql`alter table teams drop column intake_email_key_hash`);
		db.run(sql`drop table feedback_receipts`);
		db.run(sql`drop table feedback_grants`);
		db.run(sql`drop table outbound_excluded_issues`);
		db.run(sql`drop index comments_routed_idx`);
		db.run(sql`alter table comments drop column routing`);
		db.run(sql`alter table comments drop column via`);
		db.run(sql`alter table comments drop column closed_at`);
		db.run(sql`alter table oplog drop column quiet`);
		db.run(sql`alter table comments drop column idempotency_fingerprint`);
		db.run(sql`drop table flows_transitions`);
		db.run(sql`drop table flows_release_links`);
		db.run(sql`drop table issue_approvals`);
		db.run(sql`drop table hold_state`);
		db.run(sql`drop table holds`);
		db.run(sql`alter table pull_requests drop column revision`);
		db.run(sql`alter table teams drop column time_zone`);
		db.run(sql`drop table status_boards`);
		db.run(sql`delete from __drizzle_migrations where created_at >= ${entry.when}`);
		await migrate(db, migrations);
	});
	const runs = (await workspace.snapshot(owner)).signals;
	expect(Object.fromEntries(runs.map(({ id, attemptNo }) => [id, attemptNo]))).toEqual({
		"attempt-a": 1,
		"attempt-b": 2,
		"product-run": null,
	});
});

it("WEB-84: attempts claimed before 0039 get their registration's repository, other runs none", async () => {
	const workspace = await withTeam();
	expect(
		await workspace.mutate(owner, "browser", "issue", {
			name: "issue.create",
			args: { id: "work", teamId: "eng", title: "Runner work", sortOrder: "a0" },
		}),
	).toMatchObject({ ok: true });
	const entry = migrations.journal.entries.find(
		(row) => row.tag === "0040_repository_of_existing_attempts",
	);
	if (!entry) throw new Error("Missing attempt repository migration");
	const run = {
		...signal,
		kind: "run" as const,
		severity: "unknown" as const,
		state: "passed" as const,
	};
	await runInDurableObject(workspace, async (_, state) => {
		const db = drizzle(state.storage, { schema });
		db.insert(schema.sources).values(source).run();
		// As attempts claimed before 0039 were stored: the repository only on their registration.
		for (const [id, key] of [
			["site-attempt", "site-attempt"],
			["docs-attempt", "docs-attempt"],
			["product-run", "deploy-7"],
		] as const) {
			db.insert(schema.signals)
				.values({ ...run, id, key, issueId: "work", lastSentAt: 99 })
				.run();
		}
		for (const [request, repository, attempt, assignmentVersion] of [
			["site-request", "acme/site", "site-attempt", 1],
			["docs-request", "acme/docs", "docs-attempt", 2],
		] as const) {
			db.insert(schema.workRunRequests)
				.values({
					id: request,
					issueId: "work",
					assignmentVersion,
					runnerId: "runner",
					repository,
					sourceId: source.id,
					lastAttemptId: attempt,
					attempts: 1,
				})
				.run();
			db.insert(schema.workRunAttempts)
				.values({
					id: attempt,
					requestId: request,
					claimId: attempt,
					tokenHash: "hash",
					attemptNo: 1,
				})
				.run();
		}
		db.run(sql`alter table signals drop column agent_reopens`);
		db.run(sql`alter table signals drop column assign_stamp`);
		db.run(sql`drop table panel_seats`);
		db.run(sql`drop table panels`);
		db.run(sql`drop table agent_issue_edits`);
		db.run(sql`drop table rule_logs`);
		db.run(sql`drop table rules`);
		db.run(sql`alter table activities drop column undo`);
		db.run(sql`alter table webhooks drop column secret_start`);
		db.run(sql`drop index requesters_reply_key_hash_idx`);
		db.run(sql`alter table requesters drop column reply_key_hash`);
		db.run(sql`drop index teams_intake_form_key_hash_idx`);
		db.run(sql`drop index teams_intake_email_key_hash_idx`);
		db.run(sql`alter table teams drop column intake_form_key_hash`);
		db.run(sql`alter table teams drop column intake_email_key_hash`);
		db.run(sql`drop table feedback_receipts`);
		db.run(sql`drop table feedback_grants`);
		db.run(sql`drop table outbound_excluded_issues`);
		db.run(sql`drop index comments_routed_idx`);
		db.run(sql`alter table comments drop column routing`);
		db.run(sql`alter table comments drop column via`);
		db.run(sql`alter table comments drop column closed_at`);
		db.run(sql`alter table oplog drop column quiet`);
		db.run(sql`alter table comments drop column idempotency_fingerprint`);
		db.run(sql`drop table flows_transitions`);
		db.run(sql`drop table flows_release_links`);
		db.run(sql`drop table issue_approvals`);
		db.run(sql`drop table hold_state`);
		db.run(sql`drop table holds`);
		db.run(sql`alter table pull_requests drop column revision`);
		db.run(sql`alter table teams drop column time_zone`);
		db.run(sql`drop table status_boards`);
		db.run(sql`delete from __drizzle_migrations where created_at >= ${entry.when}`);
		await migrate(db, migrations);
	});
	const runs = (await workspace.snapshot(owner)).signals;
	expect(Object.fromEntries(runs.map(({ id, repository }) => [id, repository]))).toEqual({
		"site-attempt": "acme/site",
		"docs-attempt": "acme/docs",
		"product-run": null,
	});
});

it("R50: the pruning alarm takes no version in a workspace without sources", async () => {
	const ws = await withTeam();
	const before = await ws.snapshot(owner);
	await runInDurableObject(ws, (_, state) => state.storage.setAlarm(Date.now()));
	expect(await runDurableObjectAlarm(ws)).toBe(true);
	expect(await ws.snapshot(owner)).toEqual(before);
});
