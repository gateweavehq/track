import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
	DEFAULT_NOTIFICATIONS,
	INTAKE_EMAIL_ACTOR_ID,
	MAX_COMMENT_BODY_LENGTH,
	MAX_REQUESTER_QUOTE_LENGTH,
	type MutationInput,
	privateId,
} from "@gateweave/track-protocol";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	LINK_HEADER,
	MEMBER_HEADER,
	type MemberProfile,
	type RequesterNotice,
	SESSION_HEADER,
	type WorkspaceDO,
	type WorkspaceLink,
} from "../src";
import * as schema from "../src/db/schema";
import {
	prepareReplyKey,
	readRequesterNotices,
	replyKeyDigest,
	writeRequesterNotices,
} from "../src/requesters";
import { sealedKeyId } from "../src/webhook-secrets";
import { freshWorkspace, holdAlarm, SESSION, settled, type Workspace } from "./client";
import { webhookSecretSettings } from "./worker";

// What people hear of a decision on a request (TRK-41): the members who follow it, in their
// inbox, and whoever filed it through a form or by email, by email.

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const triage: MemberProfile = { ...owner, id: "user-triage", name: "Triage", role: "agent" };
const DISCLOSURE = "\n\nDrafted by an AI agent (Triage) and approved by a team member.";
const TEAM_ID = "team-1";
const LINK: WorkspaceLink = { id: "ws-1", slug: "acme", origin: "https://track.example.com" };

// A spy left behind by a failed test would wrap the next one's, and that one calls itself.
afterEach(() => {
	vi.restoreAllMocks();
});

/** Which of these texts were hashed. The spy sees the whole isolate, other tests' workspaces too. */
function digestedOf(
	digest: { mock: { calls: Parameters<SubtleCrypto["digest"]>[] } },
	texts: (string | null)[],
): string[] {
	const own = new Set<string | null>(texts);
	return digest.mock.calls
		.map(([, data]) => new TextDecoder().decode(data))
		.filter((text) => own.has(text));
}

async function setup({ link = true } = {}) {
	const workspace = freshWorkspace();
	for (const member of [owner, alice]) await workspace.syncMember(member);
	let n = 0;
	const as = async (member: MemberProfile, mutation: MutationInput) => {
		const result = await workspace.mutate(member, `client-${member.id}`, `m-${++n}`, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await as(owner, { name: "team.create", args: { id: TEAM_ID, key: "ENG", name: "Engineering" } });
	await as(owner, { name: "team.update", args: { id: TEAM_ID, patch: { intakeForm: true } } });
	// These are about who follows a request. Following the intake has its own tests.
	await as(owner, { name: "team.followIntake", args: { teamId: TEAM_ID, following: false } });
	if (link) {
		await workspace.syncMember(owner);
		const response = await workspace.fetch("https://workspace/socket", {
			headers: {
				Upgrade: "websocket",
				[MEMBER_HEADER]: owner.id,
				[LINK_HEADER]: JSON.stringify(LINK),
				[SESSION_HEADER]: JSON.stringify(SESSION),
			},
		});
		response.webSocket?.accept();
		response.webSocket?.close(1000);
	}

	const sent: RequesterNotice[] = [];
	await runInDurableObject(workspace, (instance: WorkspaceDO) => {
		const hook = instance as unknown as {
			sendRequesterNotice(notice: RequesterNotice): Promise<void>;
		};
		vi.spyOn(hook, "sendRequesterNotice").mockImplementation(async (notice) => {
			sent.push(notice);
		});
	});

	const keys = await workspace.teamIntakeKeys(owner, TEAM_ID);
	if (!keys.ok) throw new Error("Keys refused");
	const formKey = keys.value.formKey;
	if (!formKey) throw new Error("No form");
	/** Files a request through the form, as someone who left this address, or none. */
	const file = async (title: string, requester: string | null) => {
		expect(
			await workspace.fileRequest({
				via: "form",
				key: formKey,
				title,
				description: null,
				sortOrder: "a5",
				requester: requester && { workspaceId: "ws-1", email: requester },
			}),
		).toBe(true);
		const issue = (await workspace.snapshot(owner)).issues.find((each) => each.title === title);
		if (!issue) throw new Error("Not filed");
		return issue;
	};
	return { workspace, as, file, sent };
}

/**
 * Runs the alarm, which emails decisions. A decision asks for an alarm now, which can fire on its
 * own: then this finds none to start and waits for the run under way.
 */
async function runAlarm(workspace: Workspace) {
	if (!(await runDurableObjectAlarm(workspace))) await settled(workspace);
}

async function proposedDecline(draft: string, agent = triage) {
	const { workspace, as, file, sent } = await setup();
	const request = await file("Export to PDF", "sam@customer.test");
	const result = await as(agent, {
		name: "issue.decline",
		args: { id: request.id, reply: { id: "draft", body: draft } },
	});
	const [proposal] = result.proposed ?? [];
	if (!proposal) throw new Error("No proposal");
	const approve = async () => {
		await as(alice, { name: "proposal.accept", args: { id: proposal.id } });
		await runAlarm(workspace);
		return (await workspace.snapshot(owner)).comments;
	};
	return { workspace, sent, approve };
}

describe("deciding on a request", () => {
	it("R11: approval appends the attribution to the comment and requester notice", async () => {
		const { approve, sent } = await proposedDecline("Out of scope.");
		const body = `Out of scope.${DISCLOSURE}`;
		expect(await approve()).toMatchObject([{ authorId: alice.id, body }]);
		expect(sent).toMatchObject([{ accepted: false, reply: body }]);
	});

	it("R11: sanitizes control characters and escapes Markdown in the agent’s name", async () => {
		const { approve, sent } = await proposedDecline("Out of scope.", {
			...triage,
			name: "One\r\nTwo\u2028Three\u0007\u202e *_[]" + "`" + "<>\\&~",
		});
		const body =
			"Out of scope.\n\nDrafted by an AI agent (One Two Three \\*\\_\\`\\<\\>\\\\\\&\\~) and approved by a team member.";
		expect(await approve()).toMatchObject([{ body }]);
		// The email is plain text, so the name reads there as it is, without Markdown's escapes.
		const notice =
			"Out of scope.\n\nDrafted by an AI agent (One Two Three *_`<>\\&~) and approved by a team member.";
		expect(sent).toMatchObject([{ reply: notice }]);
	});

	it("R11: a name cannot become a mention in the email or a link in the comment", async () => {
		const { approve, sent } = await proposedDecline("Out of scope.", {
			...triage,
			name: `[Boss](mention:${owner.id}) ${"x".repeat(120)}`,
		});
		const name = `Boss(mention:${owner.id}) ${"x".repeat(120)}`.slice(0, 80).trim();
		const line = `\n\nDrafted by an AI agent (${name}) and approved by a team member.`;
		expect(await approve()).toMatchObject([{ body: `Out of scope.${line}` }]);
		expect(sent).toMatchObject([{ reply: `Out of scope.${line}` }]);
	});

	it("R11: names no agent when the drafting agent has left", async () => {
		const { workspace, approve, sent } = await proposedDecline("Out of scope.");
		await workspace.removeMember(triage.id);
		const body = "Out of scope.\n\nDrafted by an AI agent and approved by a team member.";
		expect(await approve()).toMatchObject([{ body }]);
		expect(sent).toMatchObject([{ reply: body }]);
	});

	it("R11: limits the draft in the comment and email quote without cutting the attribution", async () => {
		const prefix = "x".repeat(MAX_COMMENT_BODY_LENGTH - DISCLOSURE.length - 1);
		const draft = `${prefix}😀${DISCLOSURE}`.slice(0, MAX_COMMENT_BODY_LENGTH);
		const { approve, sent } = await proposedDecline(draft);
		expect(await approve()).toMatchObject([{ body: prefix + DISCLOSURE }]);
		const quoted = "x".repeat(MAX_REQUESTER_QUOTE_LENGTH - DISCLOSURE.length - 1);
		expect(sent).toMatchObject([{ reply: `${quoted}…${DISCLOSURE}` }]);
	});

	it("R11: accepting a proposal to accept the request sends no reply", async () => {
		const { workspace, as, file, sent } = await setup();
		const request = await file("Export to PDF", "sam@customer.test");
		const result = await as(triage, { name: "issue.accept", args: { id: request.id } });
		const [proposal] = result.proposed ?? [];
		if (!proposal) throw new Error("No proposal");
		await as(alice, { name: "proposal.accept", args: { id: proposal.id } });
		await runAlarm(workspace);
		expect((await workspace.snapshot(owner)).comments).toEqual([]);
		expect(sent).toMatchObject([{ accepted: true, reply: null }]);
	});

	it("R15: turning off all inbox notifications leaves the attribution in place", async () => {
		const { workspace, approve, sent } = await proposedDecline("Out of scope.");
		const off = Object.fromEntries(Object.keys(DEFAULT_NOTIFICATIONS).map((key) => [key, "off"]));
		for (const member of [owner, alice]) {
			expect(await workspace.updateNotificationSettings(member, off)).toMatchObject({
				ok: true,
				value: off,
			});
		}
		const body = `Out of scope.${DISCLOSURE}`;
		expect(await approve()).toMatchObject([{ body }]);
		expect(sent).toMatchObject([{ reply: body }]);
	});

	it("R12: sends a person’s own decline reply unchanged and tells each requester once", async () => {
		const { workspace, as, file, sent } = await setup();
		const wanted = await file("Export to PDF", "sam@customer.test");
		const unwanted = await file("Dark mode", "lee@customer.test");
		const anonymous = await file("No address", null);

		await as(alice, { name: "issue.accept", args: { id: wanted.id } });
		await as(alice, {
			name: "issue.decline",
			args: {
				id: unwanted.id,
				reply: {
					id: "comment-1",
					body: "Not this year, [@Olivia Owner](mention:user-owner) says.",
				},
			},
		});
		await as(alice, { name: "issue.accept", args: { id: anonymous.id } });
		expect((await workspace.snapshot(owner)).comments).toMatchObject([
			{ authorId: alice.id, body: "Not this year, [@Olivia Owner](mention:user-owner) says." },
		]);
		await runAlarm(workspace);

		expect(sent).toHaveLength(2);
		expect(sent).toEqual(
			expect.arrayContaining([
				{
					issueId: wanted.id,
					workspaceId: "ws-1",
					email: "sam@customer.test",
					accepted: true,
					reply: null,
					request: { title: "Export to PDF" },
					team: "Engineering",
					replyKey: expect.stringMatching(/^[a-z2-7]{26}$/),
				},
				expect.objectContaining({
					email: "lee@customer.test",
					accepted: false,
					reply: "Not this year, [@Olivia Owner](mention:user-owner) says.",
				}),
			]),
		);

		// Told once: another run sends nothing more.
		await runAlarm(workspace);
		expect(sent).toHaveLength(2);
	});

	it("tells nobody of a deleted request", async () => {
		const { workspace, as, file, sent } = await setup();
		const request = await file("Gone", "sam@customer.test");
		await as(owner, { name: "issue.delete", args: { id: request.id } });
		await runAlarm(workspace);
		expect(sent).toEqual([]);
	});

	it("tells the requester though no member's browser ever connected", async () => {
		const { workspace, as, file, sent } = await setup({ link: false });
		const request = await file("Unlinked", "sam@customer.test");
		await as(owner, { name: "issue.accept", args: { id: request.id } });
		await runAlarm(workspace);
		expect(sent).toEqual([expect.objectContaining({ workspaceId: "ws-1", accepted: true })]);
	});

	it("puts the decision in the inbox of the members who follow the request", async () => {
		const { workspace, as, sent } = await setup();
		// Alice files them herself, so she follows them.
		for (const id of ["issue-1", "issue-2"]) {
			await as(alice, {
				name: "issue.create",
				args: { id, teamId: TEAM_ID, title: id, sortOrder: "a0", intake: true },
			});
		}
		await as(owner, { name: "issue.accept", args: { id: "issue-1" } });
		await as(owner, { name: "issue.decline", args: { id: "issue-2" } });

		const inbox = (await workspace.snapshot(alice)).inbox;
		expect(inbox.find((item) => item.id === privateId("issue-1", alice.id))).toMatchObject({
			event: { type: "intake", accepted: true },
			actorId: owner.id,
			unread: 1,
		});
		// Said as a decline, not as a move to Canceled.
		expect(inbox.find((item) => item.id === privateId("issue-2", alice.id))).toMatchObject({
			event: { type: "intake", accepted: false },
			unread: 1,
		});
		// Filed by a member, they have no requester to email.
		await runAlarm(workspace);
		expect(sent).toEqual([]);
	});

	it("leaves the inbox alone for a decline that a change to the workflow makes", async () => {
		const { workspace, as } = await setup();
		await as(alice, {
			name: "issue.create",
			args: { id: "issue-1", teamId: TEAM_ID, title: "Request", sortOrder: "a0", intake: true },
		});
		await as(owner, {
			name: "status.update",
			args: { teamId: TEAM_ID, key: "backlog", patch: { category: "canceled" } },
		});
		const inbox = (await workspace.snapshot(alice)).inbox;
		expect(inbox.find((item) => item.issueId === "issue-1")).toBeUndefined();
	});

	it.each([
		{
			change: "closing a status",
			mutation: {
				name: "status.update",
				args: { teamId: TEAM_ID, key: "backlog", patch: { category: "canceled" } },
			},
		},
		{
			change: "removing a status into a closed one",
			mutation: {
				name: "status.delete",
				args: { teamId: TEAM_ID, key: "backlog", moveTo: "canceled" },
			},
		},
	] as const)("leaves no decision to make after $change", async ({ mutation }) => {
		const { workspace, as } = await setup();
		await workspace.syncMember(triage);
		await as(alice, {
			name: "issue.create",
			args: { id: "issue-1", teamId: TEAM_ID, title: "Request", sortOrder: "a0", intake: true },
		});
		await as(triage, { name: "issue.accept", args: { id: "issue-1" } });
		expect((await workspace.snapshot(alice)).proposals).toHaveLength(1);

		await as(owner, mutation);
		expect((await workspace.snapshot(alice)).proposals).toEqual([]);
	});
});

// A requester's reply to the decision email becomes a comment on their request (TRK-55).
describe("a decision whose email did not go", () => {
	/** Makes the object's sender answer as given from now on, recording what it was asked. */
	async function sender(workspace: Workspace, answer: () => Promise<"skipped" | undefined>) {
		const asked: RequesterNotice[] = [];
		await runInDurableObject(workspace, (instance: WorkspaceDO) => {
			const hook = instance as unknown as {
				sendRequesterNotice(notice: RequesterNotice): Promise<"skipped" | undefined>;
			};
			vi.spyOn(hook, "sendRequesterNotice").mockImplementation(async (notice) => {
				asked.push(notice);
				return answer();
			});
		});
		return asked;
	}
	const requesterOf = (workspace: Workspace, id: string) =>
		runInDurableObject(workspace, (instance: WorkspaceDO) => instance.requesterOf(id));
	const resend = (workspace: Workspace, id: string) =>
		runInDurableObject(workspace, (instance: WorkspaceDO) => instance.resendRequesterNotice(id));

	it("says on the request that a skipped decision was not sent, and never sends it again by itself", async () => {
		const { workspace, as, file } = await setup();
		const request = await file("Export to PDF", "sam@customer.test");
		const asked = await sender(workspace, async () => "skipped");
		await as(alice, {
			name: "issue.decline",
			args: { id: request.id, reply: { id: "c-1", body: "Not this year." } },
		});
		await runAlarm(workspace);
		expect(asked).toHaveLength(1);
		expect(await requesterOf(workspace, request.id)).toEqual({
			email: "sam@customer.test",
			unsent: { accepted: false, at: expect.any(Number) },
		});
		await runAlarm(workspace);
		expect(asked).toHaveLength(1);
	});

	it("keeps a failed send too, and a person's press sends it once, with the same reply", async () => {
		const { workspace, as, file } = await setup();
		const request = await file("Export to PDF", "sam@customer.test");
		await sender(workspace, async () => {
			throw new Error("mail service down");
		});
		vi.spyOn(console, "error").mockImplementation(() => {});
		await as(alice, {
			name: "issue.decline",
			args: { id: request.id, reply: { id: "c-1", body: "Not this year." } },
		});
		await runAlarm(workspace);
		expect((await requesterOf(workspace, request.id))?.unsent).toEqual({
			accepted: false,
			at: expect.any(Number),
		});

		const asked = await sender(workspace, async () => undefined);
		expect(await resend(workspace, request.id)).toBe("sent");
		expect(asked).toEqual([
			expect.objectContaining({
				issueId: request.id,
				email: "sam@customer.test",
				accepted: false,
				reply: "Not this year.",
				request: { title: "Export to PDF" },
			}),
		]);
		expect((await requesterOf(workspace, request.id))?.unsent).toBeNull();
		// Sent: nothing is left to send again.
		expect(await resend(workspace, request.id)).toBe("none");
		expect(asked).toHaveLength(1);
	});

	it("keeps the unsent reply where somebody named in it, and the deleted request, take it along", async () => {
		const { workspace, as, file } = await setup();
		const request = await file("Export to PDF", "sam@customer.test");
		await sender(workspace, async () => "skipped");
		await as(owner, {
			name: "issue.decline",
			args: {
				id: request.id,
				reply: { id: "c-1", body: `Ask @[Alice](mention:${alice.id}) instead.` },
			},
		});
		await runAlarm(workspace);
		const held = () =>
			runInDurableObject(workspace, async (_, state) =>
				JSON.stringify([
					drizzle(state.storage, { schema }).select().from(schema.requesters).all(),
					drizzle(state.storage, { schema }).select().from(schema.meta).all(),
				]),
			);
		expect(await held()).toContain("Alice");

		await workspace.forgetPerson(alice.id);
		expect(await held()).not.toContain("Alice");

		const asked = await sender(workspace, async () => undefined);
		expect(await resend(workspace, request.id)).toBe("sent");
		expect(asked[0]?.reply).toContain("Deleted member");
		expect(await held()).not.toContain("instead.");
	});

	it.each(["skipped", "failed"])(
		"does not bring back the name of somebody forgotten while the email was on its way, when it is %s",
		async (end) => {
			const { workspace, as, file } = await setup();
			const request = await file("Export to PDF", "sam@customer.test");
			await runInDurableObject(workspace, (instance: WorkspaceDO) => {
				const hook = instance as unknown as {
					sendRequesterNotice(notice: RequesterNotice): Promise<"skipped" | undefined>;
				};
				vi.spyOn(hook, "sendRequesterNotice").mockImplementation(async () => {
					instance.forgetPerson(alice.id);
					if (end === "failed") throw new Error("down");
					return "skipped";
				});
			});
			await as(owner, {
				name: "issue.decline",
				args: {
					id: request.id,
					reply: { id: "c-1", body: `Ask @[Alice](mention:${alice.id}) instead.` },
				},
			});
			await runAlarm(workspace);
			expect((await requesterOf(workspace, request.id))?.unsent).toMatchObject({ accepted: false });
			const rows = await runInDurableObject(workspace, async (_, state) =>
				JSON.stringify(drizzle(state.storage, { schema }).select().from(schema.requesters).all()),
			);
			expect(rows).toContain("Deleted member");
			expect(rows).not.toContain("Alice");
		},
	);

	it("leaves nothing of an unsent reply once its request is deleted", async () => {
		const { workspace, as, file } = await setup();
		const request = await file("Export to PDF", "sam@customer.test");
		await sender(workspace, async () => "skipped");
		await as(owner, {
			name: "issue.decline",
			args: { id: request.id, reply: { id: "c-1", body: "Not this year." } },
		});
		await runAlarm(workspace);
		await as(owner, { name: "issue.delete", args: { id: request.id } });
		const held = await runInDurableObject(workspace, async (_, state) =>
			JSON.stringify([
				drizzle(state.storage, { schema }).select().from(schema.requesters).all(),
				drizzle(state.storage, { schema }).select().from(schema.meta).all(),
			]),
		);
		expect(held).not.toContain("Not this year.");
		expect(held).not.toContain(request.id);
		expect(await requesterOf(workspace, request.id)).toBeNull();
	});

	it("shows the address and no unsent decision when it went, and nothing for a request filed without one", async () => {
		const { workspace, as, file, sent } = await setup();
		const request = await file("Export to PDF", "sam@customer.test");
		const anonymous = await file("No address", null);
		await as(alice, { name: "issue.accept", args: { id: request.id } });
		await runAlarm(workspace);
		expect(sent).toHaveLength(1);
		expect(await requesterOf(workspace, request.id)).toEqual({
			email: "sam@customer.test",
			unsent: null,
		});
		expect(await requesterOf(workspace, anonymous.id)).toBeNull();
		expect(await resend(workspace, request.id)).toBe("none");
	});
});

describe("replying to a decision", () => {
	async function decided() {
		const { workspace, as, file, sent } = await setup();
		const request = await file("Export to PDF", "sam@customer.test");
		await as(alice, { name: "issue.subscribe", args: { issueId: request.id, subscribed: true } });
		await as(owner, { name: "issue.accept", args: { id: request.id } });
		await runAlarm(workspace);
		const key = sent[0]?.replyKey;
		if (!key) throw new Error("No decision sent");
		return { workspace, as, request, key, sent };
	}

	it("files the requester's reply as a comment by Email, and tells those who follow it", async () => {
		const { workspace, request, key } = await decided();
		expect(
			await workspace.fileReply({
				key,
				from: "Sam@Customer.test",
				body: "Thanks! [@Olivia Owner](mention:user-owner), also in Word?",
			}),
		).toBe(true);

		const snapshot = await workspace.snapshot(alice);
		const comment = snapshot.comments.find((each) => each.issueId === request.id);
		expect(comment).toMatchObject({
			authorId: INTAKE_EMAIL_ACTOR_ID,
			body: "Thanks! [@Olivia Owner](mention:user-owner), also in Word?",
		});
		expect(snapshot.inbox.find((item) => item.issueId === request.id)).toMatchObject({
			event: { type: "comment", commentId: comment?.id },
			actorId: INTAKE_EMAIL_ACTOR_ID,
		});
		// A stranger's text mentions nobody: the owner, who does not follow it, hears nothing.
		const owners = (await workspace.snapshot(owner)).inbox;
		expect(owners.find((item) => item.issueId === request.id)).toBeUndefined();
	});

	it("takes a reply from an address filed with capitals, and stores new ones in lower case", async () => {
		const { workspace, as, file, sent } = await setup();
		const request = await file("Dark mode", "Sam.Lee@Customer.test");
		expect((await storedRequester(workspace, request.id))?.email).toBe("sam.lee@customer.test");
		// A request filed before addresses were stored in lower case.
		await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ email: "Sam.Lee@Customer.test" })
				.where(eq(schema.requesters.issueId, request.id))
				.run(),
		);
		await as(owner, { name: "issue.accept", args: { id: request.id } });
		await runAlarm(workspace);
		const key = sent[0]?.replyKey;
		if (!key) throw new Error("No decision sent");
		expect(await workspace.fileReply({ key, from: "sam.lee@customer.test", body: "Thanks" })).toBe(
			true,
		);
		expect(await workspace.fileReply({ key, from: "SAM.LEE@CUSTOMER.TEST", body: "Again" })).toBe(
			true,
		);
		expect(await workspace.fileReply({ key, from: "someone@customer.test", body: "No" })).toBe(
			false,
		);
	});

	it("takes replies only from whom the decision went to, to a request that is still there", async () => {
		const { workspace, as, request, key } = await decided();
		const reply = { key, from: "sam@customer.test", body: "Hello" };
		expect(await workspace.fileReply({ ...reply, from: "mallory@elsewhere.test" })).toBe(false);
		expect(await workspace.fileReply({ ...reply, key: "a".repeat(26) })).toBe(false);
		expect(await workspace.fileReply({ ...reply, key: key.slice(0, 16) })).toBe(false);
		expect(await workspace.fileReply({ ...reply, body: "   " })).toBe(false);
		// The gateway cleans what mail brings; the object refuses whatever it let through (TRK-79).
		expect(await workspace.fileReply({ ...reply, body: "Hello\0" })).toBe(false);
		expect(await workspace.fileReply({ ...reply, body: "Hello \ud83d" })).toBe(false);
		expect((await workspace.snapshot(owner)).comments).toEqual([]);

		await as(owner, { name: "issue.delete", args: { id: request.id } });
		expect(await workspace.fileReply(reply)).toBe(false);
	});

	it("says where a reply to a key would be filed, without filing it", async () => {
		const { workspace, as, request, key } = await decided();
		const before = (await workspace.snapshot(owner)).version;
		// The key alone: the gateway asks before it reads the message, and compares the sender after.
		expect(await workspace.replyTarget(key)).toEqual({ email: "sam@customer.test" });
		expect(await workspace.replyTarget("a".repeat(26))).toBeNull();
		expect(await workspace.replyTarget(key.slice(0, 16))).toBeNull();
		expect(await workspace.replyTarget(key.toUpperCase())).toBeNull();
		expect(await workspace.replyTarget("x".repeat(65))).toBeNull();
		const after = await workspace.snapshot(owner);
		expect(after.version).toBe(before);
		expect(after.comments).toEqual([]);

		await as(owner, { name: "issue.delete", args: { id: request.id } });
		expect(await workspace.replyTarget(key)).toBeNull();
	});

	it("keeps the same address for every reply", async () => {
		const { workspace, request, key } = await decided();
		for (const body of ["One", "Two"]) {
			expect(await workspace.fileReply({ key, from: "sam@customer.test", body })).toBe(true);
		}
		const comments = (await workspace.snapshot(owner)).comments;
		expect(comments.filter((each) => each.issueId === request.id).map((each) => each.body)).toEqual(
			["One", "Two"],
		);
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

async function storedRequester(workspace: Workspace, issueId: string) {
	return runInDurableObject(workspace, (_, state) =>
		drizzle(state.storage, { schema })
			.select()
			.from(schema.requesters)
			.where(eq(schema.requesters.issueId, issueId))
			.get(),
	);
}

async function decidedRequest() {
	const { workspace, as, file, sent } = await setup();
	const request = await file("Export to PDF", "sam@customer.test");
	await as(owner, { name: "issue.accept", args: { id: request.id } });
	await runAlarm(workspace);
	const key = sent[0]?.replyKey;
	if (!key) throw new Error("No decision sent");
	return { workspace, as, file, request, key, sent };
}

/** Installs the notice hook again, which a restarted object's new instance does not keep. */
async function hookNotices(workspace: Workspace, sent: RequesterNotice[]) {
	await runInDurableObject(workspace, (instance: WorkspaceDO) => {
		const hook = instance as unknown as {
			sendRequesterNotice(notice: RequesterNotice): Promise<void>;
		};
		vi.spyOn(hook, "sendRequesterNotice").mockImplementation(async (notice) => {
			sent.push(notice);
		});
	});
}

describe("sealing reply keys", () => {
	beforeEach(clearSecretKeys);
	afterEach(clearSecretKeys);

	it("stores the reply key sealed while the email carries the plaintext", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, request, key } = await decidedRequest();
		expect(key).toMatch(/^[a-z2-7]{26}$/);
		const row = await storedRequester(workspace, request.id);
		expect(row?.replyKey).not.toBe(key);
		expect(row?.replyKey).toMatch(/^v1\./);
		expect(row?.replyKeyHash).toBe(await replyKeyDigest(key));

		// The integration path still works end to end: the plaintext key files the reply.
		expect(await workspace.fileReply({ key, from: "sam@customer.test", body: "Thanks!" })).toBe(
			true,
		);
		expect(await workspace.replyTarget(key)).toMatchObject({ email: "sam@customer.test" });
	});

	it("opens the row's sealed key for a later notice rather than making another", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, request, key, sent } = await decidedRequest();

		await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ notice: "declined", reply: "Not now." })
				.where(eq(schema.requesters.issueId, request.id))
				.run(),
		);
		await runAlarm(workspace);
		expect(sent[1]?.replyKey).toBe(key);
		expect(sent[1]?.reply).toBe("Not now.");
	});

	it("seals a plaintext key and backfills its digest when the workspace object wakes", async () => {
		const { workspace, request, key } = await decidedRequest();
		expect((await storedRequester(workspace, request.id))?.replyKey).toBe(key);
		expect((await storedRequester(workspace, request.id))?.replyKeyHash).toBe(
			await replyKeyDigest(key),
		);

		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const restarted = await restartWorkspace(workspace);
		const row = await storedRequester(restarted, request.id);
		expect(row?.replyKey).not.toBe(key);
		expect(row?.replyKey).toMatch(/^v1\./);
		expect(row?.replyKeyHash).toBe(await replyKeyDigest(key));

		// A reply to the email sent before sealing still files, from the same address check.
		expect(await restarted.replyTarget(key)).toMatchObject({ email: "sam@customer.test" });
		expect(await restarted.fileReply({ key, from: "sam@customer.test", body: "Thanks!" })).toBe(
			true,
		);
	});

	it("opens keys under the previous key and seals them under the current one", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, request, key } = await decidedRequest();
		const before = (await storedRequester(workspace, request.id))?.replyKey;

		webhookSecretSettings.SECRETS_KEY = KEY_B;
		webhookSecretSettings.SECRETS_KEY_PREVIOUS = KEY_A;
		const resealed = await restartWorkspace(workspace);
		const after = (await storedRequester(resealed, request.id))?.replyKey;
		expect(after).toMatch(/^v1\./);
		expect(after).not.toBe(before);
		expect(after).not.toBe(key);
		expect(sealedKeyId(after ?? "")).not.toBe(sealedKeyId(before ?? ""));
		expect(await resealed.replyTarget(key)).toMatchObject({ email: "sam@customer.test" });
	});

	it("leaves the notice pending with a fixed error when no key opens the row's key", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, request, key, sent } = await decidedRequest();

		// Rotating away without the previous key leaves the row unopenable: fail closed.
		webhookSecretSettings.SECRETS_KEY = KEY_B;
		const unopened = await restartWorkspace(workspace);
		await hookNotices(unopened, sent);
		const errors: string[] = [];
		vi.spyOn(console, "error").mockImplementation((message: unknown) => {
			errors.push(String(message));
		});
		expect(await unopened.replyTarget(key)).toBeNull();
		expect(await unopened.fileReply({ key, from: "sam@customer.test", body: "Thanks!" })).toBe(
			false,
		);

		// A new decision waits rather than mailing an address nothing could file a reply to: the
		// sweep leaves the notice pending, with the fixed actionable error, until a deployment
		// opens the key again.
		await runInDurableObject(unopened, (_, state) =>
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ notice: "declined", reply: "Not now." })
				.where(eq(schema.requesters.issueId, request.id))
				.run(),
		);
		const notes: boolean[] = [];
		await runInDurableObject(unopened, (instance: WorkspaceDO) => {
			const hook = instance as unknown as {
				noteAlarmStep(step: string, failing: boolean): Promise<void>;
			};
			vi.spyOn(hook, "noteAlarmStep").mockImplementation(async (step, failing) => {
				if (step === "requester-notices") notes.push(failing);
			});
		});
		const count = sent.length;
		for (let run = 0; run < 3; run++) await runAlarm(unopened);
		expect(sent.length).toBe(count);
		// Every decision waits for the key, so the step says it keeps failing.
		expect(notes).toContain(true);
		expect(errors.some((line) => line.includes("leaves its notice pending"))).toBe(true);
		expect((await storedRequester(unopened, request.id))?.notice).toBe("declined");
		expect((await storedRequester(unopened, request.id))?.replyKey).toMatch(/^v1\./);

		// Rotating back lets the very next sweep mail it, with the key the row holds.
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		delete webhookSecretSettings.SECRETS_KEY_PREVIOUS;
		const opened = await restartWorkspace(unopened);
		await hookNotices(opened, sent);
		await runAlarm(opened);
		expect(sent.length).toBeGreaterThan(count);
		expect(sent[sent.length - 1]?.replyKey).toBe(key);
	});

	it("refuses envelope-shaped input at the format gate, and the legitimate key fails closed", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, request, key } = await decidedRequest();

		// Rows the wake pass has not backfilled yet are where the fallback reads the stored key.
		await runInDurableObject(workspace, async (_, state) => {
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ replyKeyHash: null })
				.where(eq(schema.requesters.issueId, request.id))
				.run();
			await state.storage.delete("replyKeyBackfill");
		});
		for (const bad of [undefined, "not base64 at all!!!"]) {
			clearSecretKeys();
			if (bad) webhookSecretSettings.SECRETS_KEY = bad;
			const broken = await restartWorkspace(workspace);
			vi.spyOn(console, "error").mockImplementation(() => {});
			await runInDurableObject(broken, async (_, state) => {
				drizzle(state.storage, { schema })
					.update(schema.requesters)
					.set({ replyKeyHash: null })
					.where(eq(schema.requesters.issueId, request.id))
					.run();
				await state.storage.delete("replyKeyBackfill");
				await state.storage.delete("replyKeyBackfill");
			});
			// The legitimate key, with no sealer that opens it: storage fails closed.
			expect(await broken.replyTarget(key)).toBeNull();
			// Envelope-shaped input never reaches the verification path at all: the format gate
			// turns it away before a digest is even computed. Purely synthetic, never stored.
			const digest = vi.spyOn(crypto.subtle, "digest");
			const synthetics = ["v1.not-a-key.never-stored", "v1..", ".envelope-shaped."];
			for (const synthetic of synthetics) {
				expect(await broken.replyTarget(synthetic)).toBeNull();
			}
			expect(digestedOf(digest, synthetics)).toEqual([]);
			vi.restoreAllMocks();
		}
	});

	it("finds a known key and refuses a missing one among many requesters", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, as, file, sent } = await setup();
		// Each decision asks for an alarm now, which fires on its own: it would still be mailing some
		// when the count is taken. So none runs until all are decided.
		const held = await holdAlarm(workspace);
		const ids: string[] = [];
		for (let n = 0; n < 60; n++) {
			const issue = await file(`Request ${n}`, `customer-${n}@customer.test`);
			ids.push(issue.id);
			await as(owner, { name: "issue.accept", args: { id: issue.id } });
		}
		held.mockRestore();
		await runInDurableObject(workspace, (object) => object.alarm());
		expect(sent).toHaveLength(60);
		const known = sent[41]?.replyKey;
		if (!known) throw new Error("No key");
		expect(await workspace.replyTarget(known)).toMatchObject({
			email: "customer-41@customer.test",
		});
		const missing = "a".repeat(26);
		expect(sent.some((notice) => notice.replyKey === missing)).toBe(false);
		expect(await workspace.replyTarget(missing)).toBeNull();
		// A sealed row still waiting for its digest misses — repair work, not a scan on the
		// request — and the next backfill pass repairs it, after which the index answers.
		await runInDurableObject(workspace, async (_, state) => {
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ replyKeyHash: null })
				.where(eq(schema.requesters.issueId, ids[41] ?? ""))
				.run();
			await state.storage.delete("replyKeyBackfill");
		});
		expect(await workspace.replyTarget(known)).toBeNull();
		await runAlarm(workspace);
		expect(await workspace.replyTarget(known)).toMatchObject({
			email: "customer-41@customer.test",
		});
	});

	it("files one delivery of the same mail once however close together they arrive", async () => {
		const { workspace, key } = await decidedRequest();
		// Stretch the asynchronous key resolution, so the second delivery really does pass the
		// first check before the first one writes — the race the write transaction must close.
		const digest = crypto.subtle.digest.bind(crypto.subtle);
		const stretched = vi
			.spyOn(crypto.subtle, "digest")
			.mockImplementation(async (algorithm, data) => {
				await new Promise((resolve) => setTimeout(resolve, 30));
				return digest(algorithm, data);
			});
		const deliveryId =
			crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
		let first: boolean;
		let second: boolean;
		try {
			[first, second] = await Promise.all([
				workspace.fileReply({ key, from: "sam@customer.test", body: "Thanks!", deliveryId }),
				workspace.fileReply({ key, from: "sam@customer.test", body: "Thanks!", deliveryId }),
			]);
		} finally {
			stretched.mockRestore();
		}
		expect(first).toBe(true);
		expect(second).toBe(true);
		expect(
			(await workspace.snapshot(owner)).comments.filter((comment) => comment.body === "Thanks!"),
		).toHaveLength(1);
	});

	it("holds a reply filed against a key rotated since it was read", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, request, key } = await decidedRequest();
		const rotatedKey = `rotated-${crypto.randomUUID()}`;
		// The key resolves beside the write transaction, and opening its seal is asynchronous:
		// the row's key rotates after the resolution reads it and before the write, as a sweep
		// racing the reply would leave it. The write must hold to what the resolution read.
		const filed = await runInDurableObject(workspace, async (object, state) => {
			const db = drizzle(state.storage, { schema });
			const subtle = crypto.subtle;
			const realDecrypt = subtle.decrypt.bind(subtle);
			// The candidate row is already read when its seal is opened. Rotate in that
			// same object turn, before the original decrypt returns to the reply path.
			const decrypts = vi.spyOn(subtle, "decrypt").mockImplementationOnce(async (...args) => {
				const opened = await realDecrypt(...args);
				expect(new TextDecoder().decode(opened)).toBe(key);
				db.update(schema.requesters)
					.set({ replyKey: rotatedKey })
					.where(eq(schema.requesters.issueId, request.id))
					.run();
				return opened;
			});
			try {
				return await object.fileReply({ key, from: "sam@customer.test", body: "Thanks!" });
			} finally {
				decrypts.mockRestore();
			}
		});
		expect(filed).toBe(false);
		expect((await storedRequester(workspace, request.id))?.replyKey).toBe(rotatedKey);
		expect((await workspace.snapshot(owner)).comments).toEqual([]);
	});
});

describe("the notice sweep's exact claim", () => {
	beforeEach(clearSecretKeys);
	afterEach(clearSecretKeys);

	it("leaves a same-label decision changed during preparation for the next sweep", async () => {
		const { workspace, as, file, sent } = await setup();
		const request = await file("Export to PDF", "sam@customer.test");
		// Declining asks for an alarm now, which fires on its own. Before the decision changes below,
		// it would mail the first one, so the alarm does nothing until the test runs it.
		const held = await holdAlarm(workspace);
		await as(owner, {
			name: "issue.decline",
			args: { id: request.id, reply: { id: "c-1", body: "Not now." } },
		});
		// Read and prepare beside the transaction, as the sweep does.
		const prepared = await runInDurableObject(workspace, async (_, state) => {
			const db = drizzle(state.storage, { schema });
			const rows = readRequesterNotices(db);
			const keys = new Map<string, Awaited<ReturnType<typeof prepareReplyKey>>>();
			for (const { requester } of rows) {
				keys.set(requester.issueId, await prepareReplyKey(requester.replyKey, null));
			}
			return { rows, keys };
		});
		// The decision changes while the keys are prepared: same label, new reply text.
		await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ notice: "declined", reply: "Actually, never." })
				.where(eq(schema.requesters.issueId, request.id))
				.run(),
		);
		const written = await runInDurableObject(workspace, (_, state) => {
			const db = drizzle(state.storage, { schema });
			const keys = new Map<string, NonNullable<Awaited<ReturnType<typeof prepareReplyKey>>>>();
			for (const [issueId, key] of prepared.keys) {
				if (key) keys.set(issueId, key);
			}
			return writeRequesterNotices(db, prepared.rows, keys);
		});
		// Nothing claims the stale read: no notice, and the row still waits.
		expect(written).toEqual([]);
		const row = await storedRequester(workspace, request.id);
		expect(row?.notice).toBe("declined");
		expect(row?.reply).toBe("Actually, never.");
		// The next sweep mails the decision as it stands, not as it was first read.
		held.mockRestore();
		await runInDurableObject(workspace, (_, state) => state.storage.setAlarm(Date.now() + 60_000));
		await runAlarm(workspace);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.reply).toBe("Actually, never.");
	});
});

describe("the reply key digest migration", () => {
	it("keeps the rows of a workspace with data when undone and applied again", async () => {
		const { workspace, request, key } = await decidedRequest();
		const before = await storedRequester(workspace, request.id);
		expect(before?.replyKey).toBe(key);
		await runInDurableObject(workspace, async (_, state) => {
			const storage = state.storage;
			storage.sql.exec("DROP INDEX IF EXISTS requesters_reply_key_hash_idx");
			storage.sql.exec("ALTER TABLE requesters DROP COLUMN reply_key_hash");
			storage.sql.exec("ALTER TABLE requesters ADD reply_key_hash text");
			storage.sql.exec("CREATE INDEX requesters_reply_key_hash_idx ON requesters (reply_key_hash)");
			// A workspace from before the backfill carries no completed-pass marker either.
			await state.storage.delete("replyKeyBackfill");
		});
		const after = await storedRequester(workspace, request.id);
		expect(after?.replyKey).toBe(key);
		expect(after?.email).toBe("sam@customer.test");
		expect(after?.replyKeyHash).toBeNull();
		// The wake pass backfills what the migration cannot compute in SQL.
		const restarted = await restartWorkspace(workspace);
		expect((await storedRequester(restarted, request.id))?.replyKeyHash).toBe(
			await replyKeyDigest(key),
		);
		expect(await restarted.replyTarget(key)).toMatchObject({ email: "sam@customer.test" });
	});
});

describe("the sweep under each key configuration", () => {
	beforeEach(clearSecretKeys);
	afterEach(clearSecretKeys);

	it("holds every notice before any key is written when the configured key is invalid", async () => {
		// A decision made on an unsealed deployment, then the key is set to garbage: the sweep
		// must not generate or persist a plaintext key where the operator means sealing.
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, file, key, sent } = await decidedRequest();
		void key;
		const second = await file("Dark mode", "lee@customer.test");
		// Seed the decision itself: an accept mutation wakes the alarm, which the runtime may
		// now run before the test can make the key invalid. The sweep is what is under test.
		await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ notice: "accepted" })
				.where(eq(schema.requesters.issueId, second.id))
				.run(),
		);
		webhookSecretSettings.SECRETS_KEY = "not base64 at all!!!";
		const broken = await restartWorkspace(workspace);
		await hookNotices(broken, sent);
		const errors: string[] = [];
		vi.spyOn(console, "error").mockImplementation((message: unknown) => {
			errors.push(String(message));
		});
		const count = sent.length;
		await runAlarm(broken);
		expect(sent.length).toBe(count);
		expect(errors.some((line) => line.includes("configured sealing key is invalid"))).toBe(true);
		// Nothing persisted: the new row still holds no key at all.
		expect((await storedRequester(broken, second.id))?.replyKey).toBeNull();
		expect((await storedRequester(broken, second.id))?.notice).toBe("accepted");
	});

	it("mails a new notice in plaintext where sealing is never configured", async () => {
		const { workspace, as, file, sent } = await setup();
		const request = await file("Export to PDF", "sam@customer.test");
		await as(owner, { name: "issue.accept", args: { id: request.id } });
		await runAlarm(workspace);
		expect(sent).toHaveLength(1);
		const row = await storedRequester(workspace, request.id);
		expect(row?.replyKey).toBe(sent[0]?.replyKey);
		expect(row?.replyKey).toMatch(/^[a-z2-7]{26}$/);
	});

	it("does not enumerate unbackfilled rows when the index answers", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, as, file, key, sent } = await decidedRequest();
		// A second keyed row, its digest never backfilled, stored as a malformed envelope that
		// nothing may open: enumerating it would touch what the indexed hit makes unnecessary.
		const other = await file("Dark mode", "lee@customer.test");
		await as(owner, { name: "issue.accept", args: { id: other.id } });
		await runAlarm(workspace);
		expect(sent).toHaveLength(2);
		await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ replyKey: "v1.malformed.not-an-envelope", replyKeyHash: null })
				.where(eq(schema.requesters.issueId, other.id))
				.run(),
		);
		// The malformed representation never reaches a reply path at all: the indexed key
		// resolves, the row is left alone, and a key that is not indexed simply misses.
		expect(await workspace.replyTarget(key)).toMatchObject({ email: "sam@customer.test" });
		expect(await workspace.replyTarget("z".repeat(26))).toBeNull();
	});
});

describe("the bounded backfill", () => {
	beforeEach(clearSecretKeys);
	afterEach(clearSecretKeys);

	it("resumes across batches while every reply keeps resolving", async () => {
		const { workspace, as, file, sent } = await setup();
		const keys: string[] = [];
		for (let n = 0; n < 12; n++) {
			const issue = await file(`Request ${n}`, `customer-${n}@customer.test`);
			await as(owner, { name: "issue.accept", args: { id: issue.id } });
		}
		await runAlarm(workspace);
		expect(sent).toHaveLength(12);
		for (const notice of sent) keys.push(notice.replyKey);
		// Unwind the backfill, as a workspace from before the migration carries it.
		await runInDurableObject(workspace, async (_, state) => {
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ replyKeyHash: null })
				.run();
			await state.storage.delete("replyKeyBackfill");
		});
		// One batch of five: the rest wait, and still resolve through the fallback.
		const first = await runInDurableObject(workspace, async (_, state) => {
			const db = drizzle(state.storage, { schema });
			const { maintainReplyKeys } = await import("../src/requesters");
			return maintainReplyKeys(db, null, (fn) => fn(), 0, 5);
		});
		expect(first.more).toBe(true);
		const backfilled = await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.select()
				.from(schema.requesters)
				.all()
				.filter((row) => row.replyKeyHash !== null),
		);
		expect(backfilled.length).toBeLessThan(12);
		expect(backfilled.length).toBeGreaterThan(0);
		for (const key of keys.slice(0, 4)) {
			expect(await workspace.replyTarget(key)).not.toBeNull();
		}
		// Batches resume until the history drains.
		let cursor = 0;
		for (let round = 0; round < 10; round++) {
			const remaining = await runInDurableObject(workspace, async (_, state) => {
				const db = drizzle(state.storage, { schema });
				const { maintainReplyKeys } = await import("../src/requesters");
				return maintainReplyKeys(db, null, (fn) => fn(), cursor, 5);
			});
			cursor = remaining.cursor;
			if (!remaining.more && remaining.cursor === 0) break;
			if (round > 8) break;
		}
		const drained = await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.select()
				.from(schema.requesters)
				.all()
				.filter((row) => row.replyKeyHash !== null),
		);
		expect(drained).toHaveLength(12);
		for (const key of keys) {
			expect(await workspace.replyTarget(key)).not.toBeNull();
		}
	});
});

it("answers null for the key of a deleted request", async () => {
	const { workspace, as, file, sent } = await setup();
	const request = await file("To be deleted", "sam@customer.test");
	await as(owner, { name: "issue.accept", args: { id: request.id } });
	await runAlarm(workspace);
	const key = sent[0]?.replyKey;
	if (!key) throw new Error("No key");
	expect(await workspace.replyTarget(key)).not.toBeNull();
	await as(owner, { name: "issue.delete", args: { id: request.id } });
	expect(await workspace.replyTarget(key)).toBeNull();
});

it("persists the page cursor in object storage and consumes it after a restart", async () => {
	const { workspace } = await setup();
	// 120 keyed rows with their backfill unwound, as a workspace from before the migration
	// carries them — more than one batch, so the first page cannot finish the pass.
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		for (let n = 0; n < 120; n++) {
			db.insert(schema.requesters)
				.values({
					issueId: `paged-${n}`,
					workspaceId: "ws-1",
					email: `p${n}@customer.test`,
					replyKey: `k${n.toString(36).padStart(25, "abcdefghijklmnopqrstuv")}`.slice(0, 26),
					replyKeyHash: null,
					createdAt: 1,
				})
				.run();
		}
	});
	await runInDurableObject(workspace, async (_, state) => {
		await state.storage.delete("replyKeyBackfill");
	});
	// The restart runs the real constructor: one page of one hundred, the durable cursor
	// persisted behind it, and the continuation pulled to now rather than hours away.
	const restarted = await restartWorkspace(workspace);
	const afterWake = await runInDurableObject(restarted, async (_, state) => ({
		cursor: (
			await state.storage.get<{ context?: string; cursor?: number; doneAt?: number | null }>(
				"replyKeyBackfill",
			)
		)?.cursor,
		alarm: await state.storage.getAlarm(),
		hashed: drizzle(state.storage, { schema })
			.select()
			.from(schema.requesters)
			.all()
			.filter((row) => row.replyKeyHash !== null).length,
	}));
	expect(afterWake.cursor).toBeGreaterThan(0);
	expect(afterWake.hashed).toBeGreaterThan(0);
	expect(afterWake.hashed).toBeLessThan(120);
	expect(afterWake.alarm).not.toBeNull();
	expect((afterWake.alarm as number) - Date.now()).toBeLessThan(60_000);
	// The persisted cursor is what the next alarm consumes: rows behind it, not before it.
	await runAlarm(restarted);
	const drained = await runInDurableObject(
		restarted,
		(_, state) =>
			drizzle(state.storage, { schema })
				.select()
				.from(schema.requesters)
				.all()
				.filter((row) => row.replyKeyHash !== null).length,
	);
	expect(drained).toBeGreaterThan(afterWake.hashed);
});

it("pulls a far-future alarm forward for the continuation", async () => {
	const { workspace } = await setup();
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		for (let n = 0; n < 110; n++) {
			db.insert(schema.requesters)
				.values({
					issueId: `alarm-${n}`,
					workspaceId: "ws-1",
					email: `a${n}@customer.test`,
					replyKey: `q${n.toString(36).padStart(25, "abcdefghijklmnopqrstuv")}`.slice(0, 26),
					replyKeyHash: null,
					createdAt: 1,
				})
				.run();
		}
	});
	await runInDurableObject(workspace, async (_, state) => {
		await state.storage.delete("replyKeyBackfill");
	});
	// A far-future alarm, as something unrelated could have set: the first page's more
	// pulls it forward rather than leaving the rest of the pass hours behind it.
	await runInDurableObject(workspace, async (_, state) => {
		await state.storage.setAlarm(Date.now() + 3_600_000);
	});
	const restarted = await restartWorkspace(workspace);
	const pulled = await runInDurableObject(restarted, (_, state) => state.storage.getAlarm());
	expect(pulled).not.toBeNull();
	expect((pulled as number) - Date.now()).toBeLessThan(60_000);
});

it("does not restart the backfill chain on an ordinary alarm after a completed large pass", async () => {
	const { workspace } = await setup();
	// More rows than one batch, so the pass really spans alarms before it completes.
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		for (let n = 0; n < 120; n++) {
			db.insert(schema.requesters)
				.values({
					issueId: `chain-${n}`,
					workspaceId: "ws-1",
					email: `c${n}@customer.test`,
					replyKey: `k${n.toString(36).padStart(25, "abcdefghijklmnopqrstuv")}`.slice(0, 26),
					replyKeyHash: null,
					createdAt: 1,
				})
				.run();
		}
	});
	await runInDurableObject(workspace, async (_, state) => {
		await state.storage.delete("replyKeyBackfill");
	});
	const restarted = await restartWorkspace(workspace);
	// Drain the pass across its immediate continuations until the marker says finished.
	for (let round = 0; round < 12; round++) {
		const state = await runInDurableObject(restarted, (_, st) =>
			st.storage.get<{ context?: string; cursor?: number; doneAt?: number | null }>(
				"replyKeyBackfill",
			),
		);
		if (state?.doneAt) break;
		await runAlarm(restarted);
	}
	const done = await runInDurableObject(restarted, (_, st) =>
		st.storage.get<{ context?: string; cursor?: number; doneAt?: number | null }>(
			"replyKeyBackfill",
		),
	);
	expect(done).toMatchObject({ doneAt: expect.any(Number) });
	const hashed = await runInDurableObject(
		restarted,
		(_, state) =>
			drizzle(state.storage, { schema })
				.select()
				.from(schema.requesters)
				.all()
				.filter((row) => row.replyKeyHash !== null).length,
	);
	expect(hashed).toBe(120);
	// The spy proves no row of this workspace is hashed again, and the alarm stays on the slow
	// cadence. Workspaces of earlier tests share this isolate and may hash their own rows now.
	const keys = (
		await runInDurableObject(restarted, (_, state) =>
			drizzle(state.storage, { schema }).select().from(schema.requesters).all(),
		)
	).map((row) => row.replyKey);
	const digest = vi.spyOn(crypto.subtle, "digest");
	const before = Date.now();
	await runAlarm(restarted);
	const alarm = await runInDurableObject(restarted, (_, state) => state.storage.getAlarm());
	expect((alarm as number) - before).toBeGreaterThan(60_000);
	expect(digestedOf(digest, keys)).toEqual([]);
	// Control: with its rows and its marker back at the start, the same alarm does hash them.
	await runInDurableObject(restarted, async (_, state) => {
		drizzle(state.storage, { schema }).update(schema.requesters).set({ replyKeyHash: null }).run();
		await state.storage.delete("replyKeyBackfill");
	});
	await runAlarm(restarted);
	expect(digestedOf(digest, keys)).not.toEqual([]);
});

it("restarts a pass from zero when the seal context changes in flight", async () => {
	const { workspace } = await setup();
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		for (let n = 0; n < 250; n++) {
			db.insert(schema.requesters)
				.values({
					issueId: `inflight-${n}`,
					workspaceId: "ws-1",
					email: `f${n}@customer.test`,
					replyKey: `m${n.toString(36).padStart(25, "abcdefghijklmnopqrstuv")}`.slice(0, 26),
					replyKeyHash: null,
					createdAt: 1,
				})
				.run();
		}
	});
	await runInDurableObject(workspace, async (_, state) => {
		await state.storage.delete("replyKeyBackfill");
	});
	// The first page of a plaintext pass runs, then the operator turns sealing on mid-pass:
	// rows before the cursor were hashed as plaintext, rows behind it untouched.
	const first = await restartWorkspace(workspace);
	const midState = await runInDurableObject(first, (_, st) =>
		st.storage.get<{ context?: string; cursor?: number; doneAt?: number | null }>(
			"replyKeyBackfill",
		),
	);
	expect(midState).toMatchObject({ context: "plaintext", doneAt: null });
	expect(midState?.cursor).toBeGreaterThan(0);
	webhookSecretSettings.SECRETS_KEY = KEY_A;
	// A configuration change arrives with a new deployment, so the object is reconstructed:
	// the pass must restart from zero under the new context rather than resume behind the
	// plaintext cursor.
	const rotated = await restartWorkspace(first);
	for (let round = 0; round < 12; round++) {
		const state = await runInDurableObject(rotated, (_, st) =>
			st.storage.get<{ context?: string; cursor?: number; doneAt?: number | null }>(
				"replyKeyBackfill",
			),
		);
		if (state?.doneAt && state.context !== "plaintext") break;
		await runAlarm(rotated);
	}
	const rows = await runInDurableObject(rotated, (_, state) =>
		drizzle(state.storage, { schema }).select().from(schema.requesters).all(),
	);
	expect(rows.every((row) => row.replyKeyHash !== null)).toBe(true);
	expect(rows.every((row) => row.replyKey?.startsWith("v1."))).toBe(true);
	const final = await runInDurableObject(rotated, (_, st) =>
		st.storage.get<{ context?: string; cursor?: number; doneAt?: number | null }>(
			"replyKeyBackfill",
		),
	);
	expect(final?.context).not.toBe("plaintext");
	expect(final?.doneAt).not.toBeNull();
});

describe("the paged backfill", () => {
	beforeEach(clearSecretKeys);
	afterEach(clearSecretKeys);

	it("pages past an unreadable row to the readable ones behind it", async () => {
		const { workspace, as, file, sent } = await setup();
		const first = await file("First", "a@customer.test");
		const second = await file("Second", "b@customer.test");
		await as(owner, { name: "issue.accept", args: { id: first.id } });
		await as(owner, { name: "issue.accept", args: { id: second.id } });
		await runAlarm(workspace);
		expect(sent).toHaveLength(2);
		// Unwind both, and corrupt the first into an envelope nothing opens: it must not
		// consume the batch nor keep the row behind it waiting.
		await runInDurableObject(workspace, (_, state) => {
			const db = drizzle(state.storage, { schema });
			db.update(schema.requesters)
				.set({ replyKey: "v1.malformed.not-an-envelope", replyKeyHash: null })
				.where(eq(schema.requesters.issueId, first.id))
				.run();
			db.update(schema.requesters)
				.set({ replyKeyHash: null })
				.where(eq(schema.requesters.issueId, second.id))
				.run();
		});
		const page = async (cursor: number) =>
			runInDurableObject(workspace, async (_, state) => {
				const db = drizzle(state.storage, { schema });
				const { maintainReplyKeys } = await import("../src/requesters");
				return maintainReplyKeys(db, null, (fn) => fn(), cursor, 1);
			});
		const one = await page(0);
		expect(one.more).toBe(true);
		expect(one.cursor).toBeGreaterThan(0);
		const two = await page(one.cursor);
		const rows = await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema }).select().from(schema.requesters).all(),
		);
		const badRow = rows.find((row) => row.issueId === first.id);
		const goodRow = rows.find((row) => row.issueId === second.id);
		expect(badRow?.replyKeyHash).toBeNull();
		expect(goodRow?.replyKeyHash).not.toBeNull();
		// A page exactly full at the table end cannot tell the end yet; the next probe can.
		expect((await page(two.cursor)).more).toBe(false);
	});

	it("answers a legacy plaintext row by its exact key while it waits for a batch", async () => {
		const { workspace, as, file, sent } = await setup();
		const request = await file("Legacy", "sam@customer.test");
		await as(owner, { name: "issue.accept", args: { id: request.id } });
		await runAlarm(workspace);
		const key = sent[0]?.replyKey;
		if (!key) throw new Error("No key");
		await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ replyKeyHash: null })
				.run(),
		);
		// No batch has reached it, and still the exact indexed legacy lookup answers.
		expect(await workspace.replyTarget(key)).toMatchObject({ email: "sam@customer.test" });
	});

	it("does not write over a key a notice replaced during the read", async () => {
		const { workspace, as, file, sent } = await setup();
		const request = await file("Race", "sam@customer.test");
		await as(owner, { name: "issue.accept", args: { id: request.id } });
		await runAlarm(workspace);
		const original = sent[0]?.replyKey;
		if (!original) throw new Error("No key");
		// Unwind the row, then run maintenance with the digest stretched: inside the await a
		// notice replaces the key, and the write must not put the stale one back.
		await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ replyKeyHash: null })
				.run(),
		);
		const digest = crypto.subtle.digest.bind(crypto.subtle);
		vi.spyOn(crypto.subtle, "digest").mockImplementation(async (...args) => {
			const result = await digest(...args);
			await new Promise((resolve) => setTimeout(resolve, 300));
			return result;
		});
		const maintain = runInDurableObject(workspace, async (_, state) => {
			const db = drizzle(state.storage, { schema });
			const { maintainReplyKeys } = await import("../src/requesters");
			return maintainReplyKeys(db, null, (fn) => fn(), 0, 100);
		});
		await new Promise((resolve) => setTimeout(resolve, 100));
		const replacement = "q".repeat(26);
		await runInDurableObject(workspace, (_, state) =>
			drizzle(state.storage, { schema })
				.update(schema.requesters)
				.set({ replyKey: replacement, replyKeyHash: null })
				.where(eq(schema.requesters.issueId, request.id))
				.run(),
		);
		await maintain;
		// The barrier: the stretched digest really ran inside the maintenance, so the write was
		// attempted only after the row had changed — and the compare is what skipped it.
		expect(vi.mocked(crypto.subtle.digest).mock.calls.length).toBeGreaterThan(0);
		vi.restoreAllMocks();
		const row = await storedRequester(workspace, request.id);
		expect(row?.replyKey).toBe(replacement);
	});
});
