import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
	GITHUB_ACTOR_ID,
	type IssueStatus,
	type MutationInput,
	privateId,
	type Snapshot,
	type WebhookPayload,
} from "@gateweave/track-protocol";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemberProfile, WebhookResult, WorkspaceLink } from "../src";
import * as schema from "../src/db/schema";
import { mentions, partOf } from "../src/github";
import { sealedKeyId } from "../src/webhook-secrets";
import { freshWorkspace, TestClient, type Workspace, whole } from "./client";
import { GITHUB_APP_SECRET, webhookSecretSettings } from "./worker";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const link: WorkspaceLink = { id: "ws-acme", slug: "acme", origin: "https://track.test" };

afterEach(() => {
	vi.restoreAllMocks();
});

function ok<T>(result: WebhookResult<T>): T {
	if (!result.ok) throw new Error(`${result.reason}: ${result.message}`);
	return result.value;
}

/** A workspace with team ENG, issues ENG-1 to ENG-3, and a GitHub connection. */
async function setup() {
	const workspace = freshWorkspace();
	for (const member of [owner, alice]) await workspace.syncMember(member);
	let n = 0;
	const as = async (member: MemberProfile, mutation: MutationInput) => {
		const result = await workspace.mutate(member, `client-${member.id}`, `m-${++n}`, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await as(owner, { name: "team.create", args: { id: "team-eng", key: "ENG", name: "Eng" } });
	for (const number of [1, 2, 3]) {
		await as(owner, {
			name: "issue.create",
			args: {
				id: `issue-${number}`,
				teamId: "team-eng",
				title: `Issue ${number}`,
				sortOrder: `a${number}`,
			},
		});
	}
	const { connection, secret } = ok(await workspace.createGitHubConnection(owner));
	let deliveries = 0;
	/** Sends a delivery signed with the connection's secret, as GitHub would. */
	const deliver = async (
		event: string,
		payload: unknown,
		{ deliveryId = `delivery-${++deliveries}`, key = secret } = {},
	) => {
		const body = JSON.stringify(payload);
		return workspace.github({
			connectionId: connection.id,
			deliveryId,
			event,
			signature: `sha256=${await hmac(key, body)}`,
			body,
		});
	};
	return { workspace, as, connection, secret, deliver };
}

async function hmac(secret: string, body: string): Promise<string> {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
	return [...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface PullRequestFields {
	id?: number;
	number?: number;
	title?: string;
	body?: string | null;
	state?: "open" | "closed";
	draft?: boolean;
	merged_at?: string | null;
	branch?: string;
	sha?: string;
	user?: { login: string } | null;
	author_association?: string;
}

function pullRequest(action: string, fields: PullRequestFields = {}) {
	const { branch = "eng-1-fix-login", sha = "0".repeat(40), ...rest } = fields;
	return {
		action,
		repository: { full_name: "acme/app" },
		pull_request: {
			id: 9001,
			number: 7,
			title: "Fix login",
			body: null,
			html_url: "https://github.com/acme/app/pull/7",
			state: "open",
			draft: false,
			merged_at: null,
			head: { ref: branch, sha },
			user: { login: "octocat" },
			author_association: "MEMBER",
			created_at: "2026-10-30T12:00:00Z",
			...rest,
		},
	};
}

function push(ref: string, commits: { id: string; message: string; distinct?: boolean }[]) {
	return {
		ref,
		repository: { full_name: "acme/app", default_branch: "main" },
		commits: commits.map((commit) => ({
			url: `https://github.com/acme/app/commit/${commit.id}`,
			...commit,
		})),
	};
}

async function statuses(workspace: Workspace): Promise<Record<string, IssueStatus>> {
	const { issues } = await workspace.snapshot(owner);
	return Object.fromEntries(issues.map((issue) => [issue.id, issue.status]));
}

async function setStatus(
	workspace: Workspace,
	as: (member: MemberProfile, mutation: MutationInput) => Promise<unknown>,
	id: string,
	status: IssueStatus,
) {
	const issue = whole((await workspace.snapshot(owner)).issues.find((row) => row.id === id));
	await as(owner, {
		name: "issue.update",
		args: { id, baseVersion: issue.version, patch: { status } },
	});
}

const pullRequests = async (workspace: Workspace): Promise<Snapshot["pullRequests"]> =>
	(await workspace.snapshot(owner)).pullRequests;

describe("mentions", () => {
	it("finds keys in any case, and closing ones after a closing word", () => {
		expect(mentions("Fixes eng-12 and refs ENG-3; closes: DES-1")).toEqual([
			{ teamKey: "ENG", number: 12, closing: true },
			{ teamKey: "ENG", number: 3, closing: false },
			{ teamKey: "DES", number: 1, closing: true },
		]);
		expect(mentions("feature/eng-4-search", true)).toEqual([
			{ teamKey: "ENG", number: 4, closing: true },
		]);
		expect(mentions("UTF8 is not a key, nor is 12-3 or ENG-")).toEqual([]);
	});

	it("finds the keys a text says it is part of", () => {
		expect([...partOf("Part of eng-12, and part of: DES-1. Fixes ENG-3; apart of ENG-4")]).toEqual([
			"ENG-12",
			"DES-1",
		]);
		expect([...partOf("Part of the work on ENG-5")]).toEqual([]);
	});
});

describe("connections", () => {
	it("are managed by admins, and show their secret once", async () => {
		const workspace = freshWorkspace();
		for (const member of [owner, alice]) await workspace.syncMember(member);
		expect(await workspace.createGitHubConnection(alice)).toMatchObject({
			ok: false,
			reason: "forbidden",
		});

		const { connection, secret } = ok(await workspace.createGitHubConnection(owner));
		expect(secret).toMatch(/^[0-9a-f]{64}$/);
		const listed = ok(await workspace.githubConnections(owner));
		expect(listed).toEqual([connection]);
		expect(JSON.stringify(listed)).not.toContain(secret);

		const rotated = ok(await workspace.rotateGitHubSecret(owner, connection.id));
		expect(rotated).not.toBe(secret);
		ok(await workspace.deleteGitHubConnection(owner, connection.id));
		expect(ok(await workspace.githubConnections(owner))).toEqual([]);
		expect(await workspace.deleteGitHubConnection(owner, connection.id)).toMatchObject({
			ok: false,
			reason: "not_found",
		});
	});

	it("refuse deliveries with a wrong signature, and to unknown connections", async () => {
		const { workspace, deliver, connection } = await setup();
		const before = (await workspace.snapshot(owner)).version;

		expect(await deliver("pull_request", pullRequest("opened"), { key: "not-the-secret" })).toEqual(
			{
				status: 401,
			},
		);
		const body = JSON.stringify(pullRequest("opened"));
		expect(
			await workspace.github({
				connectionId: connection.id,
				deliveryId: "unsigned",
				event: "pull_request",
				signature: null,
				body,
			}),
		).toEqual({ status: 401 });
		expect(
			await workspace.github({
				connectionId: "no-such-connection",
				deliveryId: "elsewhere",
				event: "pull_request",
				signature: `sha256=${"0".repeat(64)}`,
				body,
			}),
		).toEqual({ status: 404 });

		expect((await workspace.snapshot(owner)).version).toBe(before);
		expect(ok(await workspace.githubConnections(owner))[0]?.lastDeliveryAt).toBeNull();
	});

	it("record the last delivery, a ping included", async () => {
		const { workspace, deliver } = await setup();
		const ping = { zen: "Keep it logically awesome.", organization: { login: "acme" } };
		expect(await deliver("ping", ping)).toEqual({ status: 202 });
		expect(ok(await workspace.githubConnections(owner))[0]).toMatchObject({
			lastEvent: "ping",
			lastRepository: "acme",
		});
		await deliver("pull_request", pullRequest("opened"));
		expect(ok(await workspace.githubConnections(owner))[0]).toMatchObject({
			lastEvent: "pull_request",
			lastRepository: "acme/app",
		});
	});
});

describe("pull requests", () => {
	it("link the issues they mention and move them on as they progress", async () => {
		const { workspace, as, deliver } = await setup();
		await setStatus(workspace, as, "issue-2", "todo");

		await deliver("pull_request", pullRequest("opened", { draft: true, body: "Also ENG-2." }));
		expect(await pullRequests(workspace)).toEqual([
			expect.objectContaining({
				id: "github:9001",
				repository: "acme/app",
				number: 7,
				state: "draft",
				author: "octocat",
				issueIds: ["issue-1", "issue-2"],
				// The branch is named for ENG-1.
				closingIssueIds: ["issue-1"],
			}),
		]);
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "in_progress",
			// Named in passing, which links it and says nothing about its work.
			"issue-2": "todo",
			"issue-3": "backlog",
		});

		await deliver("pull_request", pullRequest("ready_for_review", { body: "Also ENG-2." }));
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "in_review",
			"issue-2": "todo",
		});

		const merged = {
			state: "closed",
			merged_at: "2026-10-31T09:00:00Z",
			body: "Also ENG-2.",
		} as const;
		await deliver("pull_request", pullRequest("closed", merged));
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "done",
			// Mentioned, not fixed.
			"issue-2": "todo",
		});
		expect((await pullRequests(workspace))[0]?.state).toBe("merged");

		const history = (await workspace.snapshot(owner)).activities.filter(
			(entry) => entry.issueId === "issue-1" && entry.actorId === GITHUB_ACTOR_ID,
		);
		expect(history.map((entry) => entry.change)).toEqual([
			{ type: "status", from: "backlog", to: "in_progress" },
			{ type: "status", from: "in_progress", to: "in_review" },
			{ type: "status", from: "in_review", to: "done" },
		]);
		expect((await workspace.pullRequests("issue-2")).map((row) => row.number)).toEqual([7]);
		expect(await workspace.pullRequests("issue-3")).toEqual([]);
		expect(history[0]?.source).toEqual({
			type: "pull_request",
			label: "acme/app#7",
			url: "https://github.com/acme/app/pull/7",
		});
	});

	// TRK-84: a pull request on our own board named an issue to say it was out of scope, and the issue
	// went to In Review with no work done on it.
	it("leave an issue their description only names where it is", async () => {
		const { workspace, deliver } = await setup();
		const fields = { branch: "login", body: "ENG-2 is out of scope here." };
		await deliver("pull_request", pullRequest("opened", { ...fields, draft: true }));
		await deliver("pull_request", pullRequest("ready_for_review", fields));
		await deliver("pull_request", pullRequest("edited", fields));
		expect((await statuses(workspace))["issue-2"]).toBe("backlog");
		expect((await workspace.pullRequests("issue-2")).map((row) => row.number)).toEqual([7]);

		await deliver(
			"pull_request",
			pullRequest("closed", { ...fields, state: "closed", merged_at: "2026-10-31T09:00:00Z" }),
		);
		expect((await statuses(workspace))["issue-2"]).toBe("backlog");
		const history = (await workspace.snapshot(owner)).activities.filter(
			(entry) => entry.issueId === "issue-2" && entry.actorId === GITHUB_ACTOR_ID,
		);
		expect(history).toEqual([]);
	});

	it("move an issue their title names, without closing it", async () => {
		const { workspace, deliver } = await setup();
		const fields = { branch: "login", title: "ENG-2: a better login", body: "More in ENG-2." };
		await deliver("pull_request", pullRequest("opened", { ...fields, draft: true }));
		expect((await statuses(workspace))["issue-2"]).toBe("in_progress");
		await deliver("pull_request", pullRequest("ready_for_review", fields));
		expect((await statuses(workspace))["issue-2"]).toBe("in_review");

		expect((await pullRequests(workspace))[0]?.closingIssueIds).toEqual([]);
		await deliver(
			"pull_request",
			pullRequest("closed", { ...fields, state: "closed", merged_at: "2026-10-31T09:00:00Z" }),
		);
		expect((await statuses(workspace))["issue-2"]).toBe("in_review");
	});

	it("move an issue their description says they fix as soon as it says so", async () => {
		const { workspace, as, deliver } = await setup();
		await deliver("pull_request", pullRequest("opened", { branch: "login", body: "See ENG-2." }));
		expect((await statuses(workspace))["issue-2"]).toBe("backlog");

		await deliver("pull_request", pullRequest("edited", { branch: "login", body: "Fixes ENG-2." }));
		expect((await statuses(workspace))["issue-2"]).toBe("in_review");

		// It is old news from here on, and someone may move the issue on purpose.
		await setStatus(workspace, as, "issue-2", "todo");
		await deliver(
			"pull_request",
			pullRequest("edited", { branch: "login", body: "Fixes ENG-2, at last." }),
		);
		expect((await statuses(workspace))["issue-2"]).toBe("todo");
	});

	it("close what their title or body says they fix", async () => {
		const { workspace, deliver } = await setup();
		await deliver(
			"pull_request",
			pullRequest("opened", { branch: "login", title: "Fixes ENG-2", body: "Closes eng-3" }),
		);
		expect((await pullRequests(workspace))[0]?.closingIssueIds).toEqual(["issue-2", "issue-3"]);
		await deliver(
			"pull_request",
			pullRequest("closed", {
				branch: "login",
				title: "Fixes ENG-2",
				body: "Closes eng-3",
				state: "closed",
				merged_at: "2026-10-31T09:00:00Z",
			}),
		);
		expect(await statuses(workspace)).toMatchObject({ "issue-2": "done", "issue-3": "done" });
	});

	// TRK-149: an issue built in slices was closed by its first slice, whose branch was named for it.
	it("leave open an issue they say they are part of, whatever the branch or a closing word says", async () => {
		const { workspace, deliver } = await setup();
		// The default branch is named for ENG-1, and the title says it fixes ENG-2.
		const fields = { title: "Fixes ENG-2: slice 1", body: "Part of ENG-1. Part of: eng-2." };
		await deliver("pull_request", pullRequest("opened", fields));
		expect((await pullRequests(workspace))[0]?.closingIssueIds).toEqual([]);
		// Still what the pull request is about, so it moves on while open.
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "in_review",
			"issue-2": "in_review",
		});

		await deliver(
			"pull_request",
			pullRequest("closed", { ...fields, state: "closed", merged_at: "2026-10-31T09:00:00Z" }),
		);
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "in_review",
			"issue-2": "in_review",
		});

		// The slice that finishes it says so plainly, and closes it.
		await deliver(
			"pull_request",
			pullRequest("closed", {
				id: 9002,
				number: 8,
				state: "closed",
				merged_at: "2026-10-31T10:00:00Z",
			}),
		);
		expect((await statuses(workspace))["issue-1"]).toBe("done");
	});

	// TRK-79: GitHub's text is stored as typed text is, without NUL characters or lone surrogates.
	// TRK-219: on a public repository anybody can open a pull request whose title names our issues.
	it("from a stranger link the issues they name but move none, until one of ours merges", async () => {
		const { workspace, deliver } = await setup();
		const stranger = {
			id: 9002,
			number: 8,
			branch: "eng-1-fix",
			title: "ENG-2 fix",
			author_association: "NONE",
		};
		await deliver("pull_request", pullRequest("opened", { ...stranger, draft: true }));
		await deliver("pull_request", pullRequest("ready_for_review", stranger));
		await deliver("pull_request", pullRequest("edited", { ...stranger, body: "Fixes ENG-3" }));
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "backlog",
			"issue-2": "backlog",
			"issue-3": "backlog",
		});
		const [linked] = await pullRequests(workspace);
		expect(linked?.issueIds).toEqual(["issue-1", "issue-2", "issue-3"]);
		expect(linked?.closingIssueIds).toEqual(["issue-1", "issue-3"]);
		// A field GitHub left out counts as a stranger's, and so does a bot's or a past contributor's.
		for (const author_association of [
			undefined,
			"CONTRIBUTOR",
			"FIRST_TIME_CONTRIBUTOR",
			"MANNEQUIN",
		]) {
			await deliver("pull_request", pullRequest("reopened", { ...stranger, author_association }));
		}
		expect((await statuses(workspace))["issue-2"]).toBe("backlog");
		// Merging needs write access: what the pull request closes is done, the rest stays.
		await deliver(
			"pull_request",
			pullRequest("closed", {
				...stranger,
				body: "Fixes ENG-3",
				state: "closed",
				merged_at: "2026-10-31T09:00:00Z",
			}),
		);
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "done",
			"issue-2": "backlog",
			"issue-3": "done",
		});
	});

	it("from the repository's owner, members and collaborators move the issues they name", async () => {
		for (const author_association of ["OWNER", "MEMBER", "COLLABORATOR"]) {
			const { workspace, deliver } = await setup();
			await deliver(
				"pull_request",
				pullRequest("opened", { branch: "login", title: "ENG-2 fix", author_association }),
			);
			expect((await statuses(workspace))["issue-2"], author_association).toBe("in_review");
		}
	});

	it("are stored with their text cleaned", async () => {
		const { workspace, deliver } = await setup();
		await deliver(
			"pull_request",
			pullRequest("opened", {
				title: "Fix\0 login \ud83d",
				branch: "eng-1-\0fix",
				user: { login: "octo\0cat" },
			}),
		);
		expect((await pullRequests(workspace))[0]).toMatchObject({
			title: "Fix login \ufffd",
			branch: "eng-1-fix",
			author: "octocat",
		});
	});

	it("never move an issue back, nor out of done or canceled", async () => {
		const { workspace, as, deliver } = await setup();
		await setStatus(workspace, as, "issue-1", "in_review");
		await setStatus(workspace, as, "issue-2", "canceled");
		await deliver("pull_request", pullRequest("opened", { draft: true, body: "Fixes ENG-2" }));
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "in_review",
			"issue-2": "canceled",
		});
		await deliver(
			"pull_request",
			pullRequest("closed", {
				body: "Fixes ENG-2",
				state: "closed",
				merged_at: "2026-10-31T09:00:00Z",
			}),
		);
		expect(await statuses(workspace)).toMatchObject({ "issue-1": "done", "issue-2": "canceled" });
	});

	it("link requests in intake but leave them for a person to decide on", async () => {
		const { workspace, as, deliver } = await setup();
		await as(owner, {
			name: "issue.create",
			args: { id: "request", teamId: "team-eng", title: "Request", sortOrder: "a4", intake: true },
		});
		await deliver(
			"pull_request",
			pullRequest("closed", {
				body: "Fixes ENG-4",
				state: "closed",
				merged_at: "2026-10-31T09:00:00Z",
			}),
		);
		expect((await pullRequests(workspace))[0]?.closingIssueIds).toContain("request");
		const snapshot = await workspace.snapshot(owner);
		expect(snapshot.issues.find((issue) => issue.id === "request")).toMatchObject({
			status: "backlog",
			intake: true,
		});
	});

	it("follow the team's own statuses, in its order", async () => {
		const { workspace, as, deliver } = await setup();
		const status = (
			key: string,
			name: string,
			category: "started" | "completed",
			sortOrder: string,
		) =>
			as(owner, {
				name: "status.create",
				args: { teamId: "team-eng", key, name, category, sortOrder },
			});
		// QA comes after In Review; Shipped is the only completed status once Done is gone.
		await status("qa", "QA", "started", "a2");
		await status("shipped", "Shipped", "completed", "a1");
		await as(owner, {
			name: "status.delete",
			args: { teamId: "team-eng", key: "done", moveTo: "shipped" },
		});
		await setStatus(workspace, as, "issue-2", "qa");

		await deliver("pull_request", pullRequest("opened", { body: "Fixes ENG-2" }));
		// In Review is behind QA, so ENG-2 stays.
		expect(await statuses(workspace)).toMatchObject({ "issue-1": "in_review", "issue-2": "qa" });

		await deliver(
			"pull_request",
			pullRequest("closed", {
				body: "Fixes ENG-2",
				state: "closed",
				merged_at: "2026-10-31T09:00:00Z",
			}),
		);
		expect(await statuses(workspace)).toMatchObject({ "issue-1": "shipped", "issue-2": "shipped" });

		// Without an In Review, an open pull request takes issues to the first started status.
		await as(owner, {
			name: "status.delete",
			args: { teamId: "team-eng", key: "in_review", moveTo: "qa" },
		});
		await deliver(
			"pull_request",
			pullRequest("opened", { id: 9002, number: 8, branch: "eng-3-docs" }),
		);
		expect((await statuses(workspace))["issue-3"]).toBe("in_progress");
	});

	it("leave linked issues alone on an edit, and move only those it newly links", async () => {
		const { workspace, as, deliver } = await setup();
		await deliver("pull_request", pullRequest("opened"));
		expect((await statuses(workspace))["issue-1"]).toBe("in_review");
		// Someone moves it back on purpose; a new commit or an edit must not undo that.
		await setStatus(workspace, as, "issue-1", "in_progress");
		await deliver("pull_request", pullRequest("synchronize"));
		await deliver("pull_request", pullRequest("edited", { title: "Fix login, and ENG-3" }));
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "in_progress",
			"issue-3": "in_review",
		});
		// Closing without merging moves nothing.
		await deliver("pull_request", pullRequest("closed", { state: "closed" }));
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "in_progress",
			"issue-3": "in_review",
		});
		expect((await pullRequests(workspace))[0]?.state).toBe("closed");
	});

	it("store the head revision and update it on a synchronize, without moving issues again", async () => {
		const { workspace, as, deliver } = await setup();
		const shaA = "a".repeat(40);
		const shaB = "b".repeat(40);
		await deliver("pull_request", pullRequest("opened", { sha: shaA }));
		expect((await pullRequests(workspace))[0]?.revision).toBe(shaA);
		// Someone moves the issue on purpose; a new commit must update the revision alone.
		await setStatus(workspace, as, "issue-1", "in_progress");
		await deliver("pull_request", pullRequest("synchronize", { sha: shaB }));
		expect((await pullRequests(workspace))[0]?.revision).toBe(shaB);
		expect((await statuses(workspace))["issue-1"]).toBe("in_progress");
	});

	it("stay merged when a delivery from before the merge comes late", async () => {
		const { workspace, deliver } = await setup();
		const merged = {
			state: "closed",
			merged_at: "2026-10-31T09:00:00Z",
			sha: "b".repeat(40),
		} as const;
		await deliver("pull_request", pullRequest("opened"));
		await deliver("pull_request", pullRequest("closed", merged));
		const before = await pullRequests(workspace);
		expect(before[0]?.state).toBe("merged");

		const late = { title: "An older title", sha: "a".repeat(40) };
		for (const action of ["edited", "synchronize", "opened"])
			await deliver("pull_request", pullRequest(action, late));
		expect(await pullRequests(workspace)).toEqual(before);

		// An edit made after the merge still counts: GitHub says merged in it.
		await deliver("pull_request", pullRequest("edited", { ...merged, title: "A later title" }));
		expect((await pullRequests(workspace))[0]).toMatchObject({
			state: "merged",
			title: "A later title",
		});
	});

	it("are not kept when they mention no issue of the workspace", async () => {
		const { workspace, as, deliver } = await setup();
		await as(owner, { name: "issue.delete", args: { id: "issue-3" } });
		await deliver(
			"pull_request",
			pullRequest("opened", { branch: "main-fix", body: "See DES-1, ENG-99 and ENG-3." }),
		);
		expect(await pullRequests(workspace)).toEqual([]);
	});

	it("leave the snapshot once their issues are deleted", async () => {
		const { workspace, as, deliver } = await setup();
		await deliver("pull_request", pullRequest("opened"));
		expect(await pullRequests(workspace)).toHaveLength(1);
		await as(owner, { name: "issue.delete", args: { id: "issue-1" } });
		expect(await pullRequests(workspace)).toEqual([]);
	});

	it("leave replicas while every issue they link is archived, and come back on a restore", async () => {
		const { workspace, as, deliver } = await setup();
		await deliver("pull_request", pullRequest("opened", { body: "See ENG-2." }));
		for (const id of ["issue-1", "issue-2"]) await setStatus(workspace, as, id, "done");
		const archive = (id: string, archived: boolean) =>
			as(owner, { name: "issue.archive", args: { id, archived } });
		const client = await TestClient.connect(workspace, alice);
		await client.hello((await workspace.snapshot(owner)).version);
		const prOps = () => client.ops().filter((op) => op.entity === "pullRequest");

		// It still links an issue that replicas hold whole.
		await archive("issue-1", true);
		expect(await pullRequests(workspace)).toHaveLength(1);
		await archive("issue-2", true);
		expect(await pullRequests(workspace)).toEqual([]);
		await client.op((op) => op.entity === "pullRequest");
		expect(prOps()).toEqual([expect.objectContaining({ id: "github:9001", op: "delete" })]);

		// GitHub's news of it does not bring it back while they stay archived.
		await deliver(
			"pull_request",
			pullRequest("edited", { title: "Fix login for good", body: "See ENG-2." }),
		);
		await client.op((op) => op.entity === "pullRequest" && op.version > (prOps()[0]?.version ?? 0));
		expect(prOps().map((op) => op.op)).toEqual(["delete", "delete"]);

		await archive("issue-1", false);
		await client.op((op) => op.entity === "pullRequest" && op.op === "put");
		expect(prOps().at(-1)).toMatchObject({
			op: "put",
			data: { title: "Fix login for good", issueIds: ["issue-1", "issue-2"] },
		});
		expect(await pullRequests(workspace)).toEqual([
			expect.objectContaining({ id: "github:9001", title: "Fix login for good" }),
		]);
	});
});

describe("pushes", () => {
	it("close the issues that commits on the default branch fix", async () => {
		const { workspace, deliver } = await setup();
		await deliver(
			"push",
			push("refs/heads/main", [
				{ id: "abc1234def", message: "Handle uppercase emails\n\nFixes ENG-1, refs ENG-2" },
				{ id: "fff0000aaa", message: "Fixes ENG-3", distinct: false },
			]),
		);
		await deliver("push", push("refs/heads/feature", [{ id: "0123456789", message: "fix ENG-2" }]));
		expect(await statuses(workspace)).toMatchObject({
			"issue-1": "done",
			"issue-2": "backlog",
			"issue-3": "backlog",
		});
		const entry = (await workspace.snapshot(owner)).activities.find(
			(activity) => activity.issueId === "issue-1" && activity.actorId === GITHUB_ACTOR_ID,
		);
		expect(entry?.source).toEqual({
			type: "commit",
			label: "acme/app@abc1234",
			url: "https://github.com/acme/app/commit/abc1234def",
		});
	});

	// TRK-149: the squash commit of a slice carries its pull request's text to the default branch.
	it("leave open an issue a commit says it is part of", async () => {
		const { workspace, deliver } = await setup();
		await deliver(
			"push",
			push("refs/heads/main", [
				{ id: "abc1234def", message: "Fixes ENG-1: slice 1 (#7)\n\nPart of ENG-1. Fixes ENG-3." },
			]),
		);
		expect(await statuses(workspace)).toMatchObject({ "issue-1": "backlog", "issue-3": "done" });
	});
});

describe("GitHub's changes", () => {
	it("apply once when GitHub delivers again", async () => {
		const { workspace, as, deliver } = await setup();
		await deliver("pull_request", pullRequest("opened"), { deliveryId: "same" });
		await setStatus(workspace, as, "issue-1", "todo");
		const version = (await workspace.snapshot(owner)).version;
		expect(await deliver("pull_request", pullRequest("opened"), { deliveryId: "same" })).toEqual({
			status: 202,
		});
		expect((await workspace.snapshot(owner)).version).toBe(version);
		expect((await statuses(workspace))["issue-1"]).toBe("todo");
	});

	it("reach subscribers' inboxes and webhooks as GitHub's", async () => {
		const { workspace, as, deliver } = await setup();
		const sent: string[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			sent.push(await new Request(input, init).text());
			return new Response(null, { status: 204 });
		});
		ok(
			await workspace.createWebhook(owner, link, {
				url: "https://hooks.test/track",
				events: ["issue.updated"],
				teamId: null,
				agentId: null,
			}),
		);
		await as(alice, { name: "issue.subscribe", args: { issueId: "issue-1", subscribed: true } });
		await deliver("pull_request", pullRequest("opened"));

		const item = (await workspace.snapshot(alice)).inbox.find((row) => row.issueId === "issue-1");
		expect(item).toMatchObject({
			id: privateId("issue-1", alice.id),
			actorId: GITHUB_ACTOR_ID,
			event: { type: "status", from: "backlog", to: "in_review" },
			unread: 1,
		});
		await vi.waitFor(async () => {
			await runDurableObjectAlarm(workspace);
			expect(sent).toHaveLength(1);
		});
		const payload = JSON.parse(sent[0] ?? "") as WebhookPayload;
		expect(payload).toMatchObject({
			type: "issue.updated",
			data: { actor: { id: GITHUB_ACTOR_ID, name: "GitHub", type: "system" } },
		});
	});

	it("make a stale offline edit to the status conflict", async () => {
		const { workspace, deliver } = await setup();
		const stale = whole(
			(await workspace.snapshot(owner)).issues.find((row) => row.id === "issue-1"),
		);
		await deliver("pull_request", pullRequest("opened"));
		const result = await workspace.mutate(owner, "offline-laptop", "late-edit", {
			name: "issue.update",
			args: { id: "issue-1", baseVersion: stale.version, patch: { status: "todo" } },
		});
		expect(result).toMatchObject({ ok: false, reason: "conflict" });
		expect((await statuses(workspace))["issue-1"]).toBe("in_review");
	});
});

describe("the GitHub App", () => {
	const installation = { id: "4242", account: "acme" };

	/** Sends a delivery about `installationId`, signed with `key`, to the connection `connectionId`. */
	async function deliverAs(
		workspace: Workspace,
		connectionId: string,
		event: string,
		payload: object,
		{ key = GITHUB_APP_SECRET, installationId = 4242, deliveryId = crypto.randomUUID() } = {},
	) {
		const body = JSON.stringify({ ...payload, installation: { id: installationId } });
		return workspace.github({
			connectionId,
			deliveryId,
			event,
			signature: `sha256=${await hmac(key, body)}`,
			body,
		});
	}

	it("connects an installation for admins only, once, with no secret of its own", async () => {
		const { workspace } = await setup();
		expect(await workspace.connectGitHubApp(alice, installation)).toMatchObject({
			ok: false,
			reason: "forbidden",
		});
		const connected = ok(await workspace.connectGitHubApp(owner, installation));
		expect(connected.installation).toEqual(installation);
		// Connecting it again keeps the one connection, with the account's current name.
		const again = ok(
			await workspace.connectGitHubApp(owner, { ...installation, account: "acme-inc" }),
		);
		expect(again.id).toBe(connected.id);
		const connections = ok(await workspace.githubConnections(owner));
		expect(connections.filter((each) => each.installation !== null)).toEqual([
			{ ...connected, installation: { id: "4242", account: "acme-inc" } },
		]);
		// GitHub keeps the app's secret: there is none here to replace.
		expect(await workspace.rotateGitHubSecret(owner, connected.id)).toMatchObject({
			ok: false,
			reason: "not_found",
		});
	});

	it("takes deliveries signed with the app's secret, about its own installation only", async () => {
		const { workspace } = await setup();
		const { id } = ok(await workspace.connectGitHubApp(owner, installation));
		// A signature with any other secret is refused.
		expect(
			await deliverAs(workspace, id, "pull_request", pullRequest("opened"), { key: "guess" }),
		).toEqual({ status: 401 });
		// Another installation's delivery is signed with the same secret, and is not this one's.
		expect(
			await deliverAs(workspace, id, "pull_request", pullRequest("opened"), {
				installationId: 9999,
			}),
		).toEqual({ status: 401 });
		expect((await statuses(workspace))["issue-1"]).toBe("backlog");

		expect(await deliverAs(workspace, id, "pull_request", pullRequest("opened"))).toEqual({
			status: 202,
		});
		expect((await statuses(workspace))["issue-1"]).toBe("in_review");
	});

	it("drops the connection when the app is uninstalled", async () => {
		const { workspace } = await setup();
		const { id } = ok(await workspace.connectGitHubApp(owner, installation));
		expect(await deliverAs(workspace, id, "installation", { action: "suspend" })).toEqual({
			status: 202,
		});
		expect(ok(await workspace.githubConnections(owner)).some((each) => each.id === id)).toBe(true);
		expect(await deliverAs(workspace, id, "installation", { action: "deleted" })).toEqual({
			status: 202,
		});
		expect(ok(await workspace.githubConnections(owner)).some((each) => each.id === id)).toBe(false);
		expect(await deliverAs(workspace, id, "pull_request", pullRequest("opened"))).toEqual({
			status: 404,
		});
	});
});

const KEY_A = "YWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWE=";
const KEY_B = "YmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmI=";

function clearSecretKeys() {
	delete webhookSecretSettings.SECRETS_KEY;
	delete webhookSecretSettings.SECRETS_KEY_PREVIOUS;
}

async function restartWorkspace(workspace: Workspace): Promise<Workspace> {
	await runInDurableObject(workspace, (_, state) => state.abort("restart")).catch(() => {});
	const fresh = env.WORKSPACE.get(workspace.id);
	await fresh.moveDigest();
	return fresh;
}

async function storedConnectionSecret(workspace: Workspace, connectionId: string) {
	return runInDurableObject(
		workspace,
		(_, state) =>
			drizzle(state.storage, { schema })
				.select({ secret: schema.githubConnections.secret })
				.from(schema.githubConnections)
				.where(eq(schema.githubConnections.id, connectionId))
				.get()?.secret,
	);
}

/** Sends a delivery signed with `key` through the given object stub, as GitHub would. */
async function deliverTo(
	stub: Workspace,
	connectionId: string,
	key: string,
	event: string,
	payload: unknown,
	deliveryId: string,
) {
	const body = JSON.stringify(payload);
	return stub.github({
		connectionId,
		deliveryId,
		event,
		signature: `sha256=${await hmac(key, body)}`,
		body,
	});
}

const PUSH = {
	ref: "refs/heads/main",
	repository: { full_name: "acme/widgets", default_branch: "main" },
	commits: [],
};

describe("sealing connection secrets", () => {
	beforeEach(clearSecretKeys);
	afterEach(clearSecretKeys);

	it("stores created and rotated secrets sealed, while deliveries verify", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, connection, secret, deliver } = await setup();
		expect(await storedConnectionSecret(workspace, connection.id)).not.toBe(secret);
		expect(await storedConnectionSecret(workspace, connection.id)).toMatch(/^v1\./);

		// The integration path still uses the plaintext only in memory: a signed delivery applies.
		const result = await deliver("push", {
			ref: "refs/heads/main",
			repository: { full_name: "acme/widgets", default_branch: "main" },
			commits: [],
		});
		expect(result.status).toBe(202);

		const rotated = ok(await workspace.rotateGitHubSecret(owner, connection.id));
		expect(await storedConnectionSecret(workspace, connection.id)).not.toBe(rotated);
		expect(await storedConnectionSecret(workspace, connection.id)).toMatch(/^v1\./);
		// The old secret no longer verifies, the new one does.
		const stale = await deliver("push", {
			ref: "refs/heads/main",
			repository: { full_name: "acme/widgets", default_branch: "main" },
			commits: [],
		});
		expect(stale.status).toBe(401);
		const fresh = await deliver(
			"push",
			{
				ref: "refs/heads/main",
				repository: { full_name: "acme/widgets", default_branch: "main" },
				commits: [],
			},
			{ key: rotated },
		);
		expect(fresh.status).toBe(202);
	});

	it("seals a plaintext row when the workspace object wakes", async () => {
		const { workspace, connection, secret } = await setup();
		expect(await storedConnectionSecret(workspace, connection.id)).toBe(secret);

		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const restarted = await restartWorkspace(workspace);
		expect(await storedConnectionSecret(restarted, connection.id)).not.toBe(secret);
		expect(await storedConnectionSecret(restarted, connection.id)).toMatch(/^v1\./);

		// The value still works end to end after sealing.
		const result = await deliverTo(restarted, connection.id, secret, "push", PUSH, "d-wake");
		expect(result.status).toBe(202);
	});

	it("opens rows under the previous key and seals them under the current one", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, connection, secret } = await setup();
		const before = await storedConnectionSecret(workspace, connection.id);

		webhookSecretSettings.SECRETS_KEY = KEY_B;
		webhookSecretSettings.SECRETS_KEY_PREVIOUS = KEY_A;
		const resealed = await restartWorkspace(workspace);
		const after = await storedConnectionSecret(resealed, connection.id);
		expect(after).toMatch(/^v1\./);
		expect(after).not.toBe(before);
		expect(after).not.toBe(secret);
		expect(sealedKeyId(after ?? "")).not.toBe(sealedKeyId(before ?? ""));

		const result = await deliverTo(resealed, connection.id, secret, "push", PUSH, "d-resealed");
		expect(result.status).toBe(202);
	});

	it("refuses deliveries of a row no key opens, without exposing what is stored", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, connection, secret } = await setup();

		// Rotating away without the previous key leaves the row unopenable: fail closed.
		webhookSecretSettings.SECRETS_KEY = KEY_B;
		const unopened = await restartWorkspace(workspace);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const result = await deliverTo(unopened, connection.id, secret, "push", PUSH, "d-unopened");
		expect(result.status).toBe(401);
		const logged = errors.mock.calls.flat().join(" ");
		expect(logged).not.toMatch(/[0-9a-f]{64}/);
		expect(unopened.id).toBe(workspace.id);
	});

	it("refuses a sealed row when the deployment has no key configured", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, connection, secret } = await setup();
		expect(await storedConnectionSecret(workspace, connection.id)).toMatch(/^v1\./);

		// The sealing key disappears — a misconfiguration, not a rotation: the envelope must not
		// pass for a plaintext secret, so the delivery is refused even correctly signed. The spy
		// proves the refusal comes before the signature verification primitive is ever reached:
		// nothing stored is ever offered to it as the key.
		clearSecretKeys();
		const unsealed = await restartWorkspace(workspace);
		vi.spyOn(console, "error").mockImplementation(() => {});
		const verified = vi.spyOn(crypto.subtle, "verify");
		const result = await deliverTo(unsealed, connection.id, secret, "push", PUSH, "d-nokey");
		expect(result.status).toBe(401);
		expect(verified).not.toHaveBeenCalled();
		verified.mockRestore();
	});

	it("refuses a sealed row when the configured key is invalid", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, connection, secret } = await setup();

		webhookSecretSettings.SECRETS_KEY = "not base64 at all!!!";
		const broken = await restartWorkspace(workspace);
		vi.spyOn(console, "error").mockImplementation(() => {});
		const verified = vi.spyOn(crypto.subtle, "verify");
		const result = await deliverTo(broken, connection.id, secret, "push", PUSH, "d-badkey");
		expect(result.status).toBe(401);
		expect(verified).not.toHaveBeenCalled();
		verified.mockRestore();
	});

	it("never seals an installation connection's empty secret", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace } = await setup();
		ok(await workspace.connectGitHubApp(owner, { id: "12345", account: "acme" }));
		const rows = await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema }).select().from(schema.githubConnections).all(),
		);
		const installation = rows.find((row) => row.installationId === "12345");
		expect(installation?.secret).toBe("");
	});
});
