import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import {
	DEFAULT_NOTIFICATIONS,
	EMAIL_DELAY_MS,
	EMAIL_INTERVAL_MS,
	type MutationInput,
	privateId,
} from "@gateweave/track-protocol";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it, vi } from "vitest";
import {
	type InboxDigest,
	LINK_HEADER,
	MEMBER_HEADER,
	type MemberProfile,
	type PushNotice,
	SESSION_HEADER,
	type WorkspaceDO,
	type WorkspaceLink,
} from "../src";
import * as schema from "../src/db/schema";
import { remindDue } from "../src/reminders";
import { alarmStepProbe } from "../src/workspace-do";
import { freshWorkspace, SESSION, settled, type Workspace, whole } from "./client";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const alice: MemberProfile = {
	...owner,
	id: "user-alice",
	name: "Alice",
	email: "alice@example.com",
	role: "member",
};
const bob: MemberProfile = { ...owner, id: "user-bob", name: "Bob", role: "member" };
const triage: MemberProfile = { ...owner, id: "user-triage", name: "Triage", role: "agent" };
const TEAM_ID = "team-1";
const ISSUE_ID = "issue-1";

/**
 * A workspace with a team, an issue assigned to nobody yet, and every test member in it. `sent`
 * has the digests the object sends, and `pushed` its pushes.
 */
async function setup({ link = true } = {}) {
	const workspace = freshWorkspace();
	for (const member of [owner, alice, bob, triage]) await workspace.syncMember(member);
	let n = 0;
	const as = async (member: MemberProfile, mutation: MutationInput) => {
		const result = await workspace.mutate(member, `client-${member.id}`, `m-${++n}`, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await as(owner, { name: "team.create", args: { id: TEAM_ID, key: "ENG", name: "Engineering" } });
	await as(owner, {
		name: "issue.create",
		args: { id: ISSUE_ID, teamId: TEAM_ID, title: "Ship email", sortOrder: "a0" },
	});
	if (link) await connect(workspace, owner, LINK);

	const digests: InboxDigest[] = [];
	const pushes: PushNotice[] = [];
	await runInDurableObject(workspace, async (instance: WorkspaceDO) => {
		const hook = instance as unknown as {
			sendInboxDigest(digest: InboxDigest): Promise<void>;
			sendPush(notice: PushNotice): Promise<void>;
		};
		vi.spyOn(hook, "sendInboxDigest").mockImplementation(async (digest) => {
			digests.push(digest);
		});
		vi.spyOn(hook, "sendPush").mockImplementation(async (notice) => {
			pushes.push(notice);
		});
	});

	const update = async (member: MemberProfile, patch: Record<string, unknown>) => {
		const issue = whole(
			(await workspace.snapshot(owner)).issues.find((row) => row.id === ISSUE_ID),
		);
		await as(member, {
			name: "issue.update",
			args: { id: ISSUE_ID, baseVersion: issue.version, patch },
		} as MutationInput);
	};
	// Alice's digests. The owner, who made the issue, hears of comments too.
	const sent = {
		get alice() {
			return digests.filter((digest) => digest.member.id === alice.id);
		},
	};
	const pushed = {
		get alice() {
			return pushes.filter((notice) => notice.member.id === alice.id);
		},
	};
	return { workspace, as, update, sent, pushed };
}

const LINK: WorkspaceLink = { id: "ws-1", slug: "acme", origin: "https://track.example.com" };

/** Opens and closes a socket, as a browser does through the gateway, which records the link. */
async function connect(workspace: Workspace, member: MemberProfile, link: WorkspaceLink) {
	await workspace.syncMember(member);
	const response = await workspace.fetch("https://workspace/socket", {
		headers: {
			Upgrade: "websocket",
			[MEMBER_HEADER]: member.id,
			[LINK_HEADER]: JSON.stringify(link),
			[SESSION_HEADER]: JSON.stringify(SESSION),
		},
	});
	response.webSocket?.accept();
	response.webSocket?.close(1000);
}

const comment = (id: string, body = "Looks good") =>
	({ name: "comment.create", args: { id, issueId: ISSUE_ID, body } }) satisfies MutationInput;

/** When the member's item on the issue is to be emailed, read from storage. */
async function emailAt(workspace: Workspace, member: MemberProfile) {
	return runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		const row = db
			.select({ emailAt: schema.inboxItems.emailAt })
			.from(schema.inboxItems)
			.where(sql`${schema.inboxItems.id} = ${privateId(ISSUE_ID, member.id)}`)
			.get();
		return row?.emailAt ?? null;
	});
}

/** Runs the alarm now, rather than when it is scheduled. */
async function alarm(workspace: Workspace) {
	await settled(workspace);
	expect(await runDurableObjectAlarm(workspace)).toBe(true);
}

/** Moves the clock on, as far as email is concerned: waiting email and past digests age. */
async function later(workspace: Workspace, ms: number) {
	await settled(workspace);
	await runInDurableObject(workspace, (_, state) => {
		const db = drizzle(state.storage, { schema });
		db.run(sql`update inbox_items set email_at = email_at - ${ms} where email_at is not null`);
		db.run(
			sql`update notification_settings set emailed_at = emailed_at - ${ms} where emailed_at is not null`,
		);
	});
}

describe("notification settings", () => {
	it("start from the defaults, change by kind, and are a person's own", async () => {
		const { workspace } = await setup();
		expect(await workspace.notificationSettings(alice)).toEqual({
			ok: true,
			value: DEFAULT_NOTIFICATIONS,
		});
		expect(
			await workspace.updateNotificationSettings(alice, { status: "off", proposal: "email" }),
		).toEqual({
			ok: true,
			value: { ...DEFAULT_NOTIFICATIONS, status: "off", proposal: "email" },
		});
		expect(await workspace.notificationSettings(bob)).toEqual({
			ok: true,
			value: DEFAULT_NOTIFICATIONS,
		});

		expect(await workspace.updateNotificationSettings(alice, { status: "loud" })).toMatchObject({
			ok: false,
			reason: "invalid",
		});
		expect(await workspace.updateNotificationSettings(alice, { mentions: "off" })).toMatchObject({
			ok: false,
			reason: "invalid",
		});
		expect(await workspace.notificationSettings(triage)).toMatchObject({
			ok: false,
			reason: "forbidden",
		});
	});

	it("keep a kind turned off out of the inbox, and subscribe all the same", async () => {
		const { workspace, as, update } = await setup();
		await workspace.updateNotificationSettings(alice, { comment: "off" });
		await update(owner, { assigneeId: alice.id });
		await as(alice, {
			name: "inbox.update",
			args: { items: [{ issueId: ISSUE_ID, seen: Date.now() }], patch: { read: true } },
		});

		await as(bob, comment("comment-1"));
		const snapshot = await workspace.snapshot(alice);
		expect(snapshot.inbox[0]).toMatchObject({ event: { type: "assigned" }, unread: 0 });

		await update(bob, { status: "in_progress" });
		expect((await workspace.snapshot(alice)).inbox[0]).toMatchObject({
			event: { type: "status", to: "in_progress" },
			unread: 1,
		});
		expect((await workspace.snapshot(alice)).subscriptions).toEqual([
			expect.objectContaining({ issueId: ISSUE_ID, subscribed: true }),
		]);
	});
});

describe("inbox email", () => {
	it("sends news left unread as a digest, once, after a while", async () => {
		const { workspace, update, as, sent } = await setup();
		const before = Date.now();
		await update(owner, { assigneeId: alice.id });
		await as(bob, comment("comment-1", "Can you take this **today**?"));

		const at = await emailAt(workspace, alice);
		expect(at).toBeGreaterThanOrEqual(before + EMAIL_DELAY_MS);
		// Delivery timing is never sent to the browser.
		expect((await workspace.snapshot(alice)).inbox[0]).not.toHaveProperty("emailAt");
		expect((await workspace.snapshot(alice)).inbox[0]).not.toHaveProperty("pushAt");
		await alarm(workspace);
		expect(sent.alice).toEqual([]);
		// The alarm comes back for it.
		const next = await runInDurableObject(workspace, (_, state) => state.storage.getAlarm());
		expect(next).toBeLessThanOrEqual(at ?? 0);

		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toEqual([
			{
				workspace: LINK,
				member: { id: alice.id, name: "Alice", email: "alice@example.com" },
				items: [
					{
						issue: { key: "ENG-1", title: "Ship email" },
						event: { type: "comment", commentId: "comment-1" },
						actor: "Bob",
						actorIsAgent: false,
						unread: 2,
						updatedAt: expect.any(Number),
						comment: "Can you take this **today**?",
						statusName: null,
					},
				],
			},
		]);
		expect(await emailAt(workspace, alice)).toBeNull();
		await alarm(workspace);
		expect(sent.alice).toHaveLength(1);
	});

	it("sends nothing for news that is no longer so, or a kind the person wants in the inbox alone", async () => {
		const { workspace, update, as, sent } = await setup();
		// Assigned, and unassigned before the email went: unassigned is inbox news by default.
		await update(owner, { assigneeId: alice.id });
		await update(owner, { assigneeId: null });
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toEqual([]);

		// A mention whose comment was deleted before the email went.
		await as(bob, comment("comment-9", `[@Alice](mention:${alice.id}) can you look?`));
		await as(bob, { name: "comment.delete", args: { id: "comment-9" } });
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toEqual([]);
	});

	it("sends nothing for a proposal somebody already decided", async () => {
		const { workspace, sent } = await setup();
		const now = Date.now();
		// A proposal waiting in Alice's inbox for email, decided before the email went.
		await runInDurableObject(workspace, (_, state) => {
			const db = drizzle(state.storage, { schema });
			db.insert(schema.proposals)
				.values({
					id: "proposal-done",
					issueId: ISSUE_ID,
					agentId: triage.id,
					change: { kind: "status", to: "todo" } as never,
					status: "dismissed",
					createdAt: now,
					updatedAt: now,
				})
				.run();
			db.insert(schema.inboxItems)
				.values({
					id: privateId(ISSUE_ID, alice.id),
					issueId: ISSUE_ID,
					memberId: alice.id,
					event: {
						type: "proposal",
						proposalId: "proposal-done",
						change: { kind: "status", to: "todo" },
					} as never,
					actorId: triage.id,
					unread: 1,
					updatedAt: now,
					emailAt: now - 1,
				})
				.run();
		});
		await alarm(workspace);
		expect(sent.alice).toEqual([]);
	});

	it("leaves out news read, archived or snoozed before its time", async () => {
		const { workspace, as, sent } = await setup();
		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: true } });
		const patches = [{ read: true }, { archived: true }, { snoozedUntil: Date.now() + 60_000 }];
		for (const [n, patch] of patches.entries()) {
			await as(bob, comment(`comment-${n}`));
			expect(await emailAt(workspace, alice)).not.toBeNull();
			const items = [{ issueId: ISSUE_ID, seen: Date.now() + 1000 }];
			await as(alice, { name: "inbox.update", args: { items, patch } });
			expect(await emailAt(workspace, alice)).toBeNull();
		}
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toEqual([]);
	});

	it("emails only the kinds a person wants by email", async () => {
		const { workspace, update, as, sent } = await setup();
		await workspace.updateNotificationSettings(alice, { comment: "inbox" });
		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: true } });
		await as(bob, comment("comment-1"));
		await update(bob, { status: "todo" });
		expect(await emailAt(workspace, alice)).toBeNull();

		// News by email keeps its time when news for the inbox alone follows it.
		await update(owner, { assigneeId: alice.id });
		const at = await emailAt(workspace, alice);
		await update(bob, { status: "in_progress" });
		expect(await emailAt(workspace, alice)).toBe(at);
		// The email names the status as the team does when it goes out.
		await as(owner, {
			name: "status.update",
			args: { teamId: TEAM_ID, key: "in_progress", patch: { name: "Doing" } },
		});

		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toHaveLength(1);
		expect(sent.alice[0]?.items).toEqual([
			expect.objectContaining({
				event: { type: "status", from: "todo", to: "in_progress" },
				statusName: "Doing",
			}),
		]);
	});

	it("drops what waits for a kind of news a person turns away from email", async () => {
		const { workspace, update, as, sent } = await setup();
		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: true } });
		await as(bob, comment("comment-1"));
		expect(await emailAt(workspace, alice)).not.toBeNull();
		// Other kinds still reach email.
		await workspace.updateNotificationSettings(alice, { comment: "inbox" });
		expect(await emailAt(workspace, alice)).toBeNull();

		// News by email that news for the inbox alone followed is kept when another kind changes.
		await update(owner, { assigneeId: alice.id });
		await update(bob, { status: "in_progress" });
		const at = await emailAt(workspace, alice);
		await workspace.updateNotificationSettings(alice, { mention: "off" });
		expect(await emailAt(workspace, alice)).toBe(at);
		expect(sent.alice).toEqual([]);
	});

	it.each([
		{ news: "a due reminder", ended: "completed", remind: true, patch: { status: "done" } },
		{ news: "an assignment", ended: "given up", remind: false, patch: { assigneeId: null } },
	])("leaves out $news the member has since $ended", async ({ remind, patch }) => {
		const { workspace, update, sent } = await setup();
		await update(owner, { assigneeId: alice.id, dueDate: "2030-03-04" });
		if (remind) {
			await runInDurableObject(workspace, (_, state) => {
				state.storage.transactionSync(() =>
					remindDue(drizzle(state.storage, { schema }), Date.parse("2030-03-04T09:00:00Z")),
				);
			});
		}
		await update(alice, patch);
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toEqual([]);
		// Nothing went, so the next news does not wait out the hour between emails.
		await update(owner, { assigneeId: null });
		await update(bob, { assigneeId: alice.id, status: "todo" });
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toHaveLength(1);
	});

	it("emails a person at most once an hour from a workspace", async () => {
		const { workspace, update, as, sent } = await setup();
		await update(owner, { assigneeId: alice.id });
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toHaveLength(1);

		await as(bob, comment("comment-1"));
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toHaveLength(1);

		await later(workspace, EMAIL_INTERVAL_MS - EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toHaveLength(2);
		expect(sent.alice[1]?.items).toEqual([
			expect.objectContaining({ event: { type: "comment", commentId: "comment-1" } }),
		]);
	});

	it("stops when a person unsubscribes, and drops what was waiting", async () => {
		const { workspace, update, sent } = await setup();
		await update(owner, { assigneeId: alice.id });
		expect(await workspace.unsubscribe(alice.id)).toBe(true);
		expect(await workspace.notificationSettings(alice)).toEqual({
			ok: true,
			value: {
				...DEFAULT_NOTIFICATIONS,
				assigned: "inbox",
				comment: "inbox",
				mention: "inbox",
				due: "inbox",
				request: "inbox",
			},
		});
		expect(await emailAt(workspace, alice)).toBeNull();
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toEqual([]);

		expect(await workspace.unsubscribe(triage.id)).toBe(false);
		expect(await workspace.unsubscribe("user-nobody")).toBe(false);
	});

	it("quotes the comment that mentions someone, with current names, and signs reminders Track", async () => {
		const { workspace, update, as, sent } = await setup();
		await as(bob, comment("comment-1", "Thoughts, [@Al](mention:user-alice)?"));
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toEqual([
			expect.objectContaining({
				items: [
					expect.objectContaining({
						event: { type: "mention", commentId: "comment-1" },
						actor: "Bob",
						comment: "Thoughts, @Alice?",
					}),
				],
			}),
		]);

		await update(owner, { assigneeId: alice.id, dueDate: "2030-03-04" });
		await runInDurableObject(workspace, (_, state) => {
			state.storage.transactionSync(() =>
				remindDue(drizzle(state.storage, { schema }), Date.parse("2030-03-04T09:00:00Z")),
			);
		});
		await later(workspace, EMAIL_INTERVAL_MS);
		await alarm(workspace);
		expect(sent.alice[1]?.items).toEqual([
			expect.objectContaining({
				event: { type: "due", on: "2030-03-04" },
				actor: "Track",
				comment: null,
			}),
		]);
	});

	it("drops email that is due when no link to the workspace was recorded", async () => {
		const { workspace, update, sent } = await setup({ link: false });
		await update(owner, { assigneeId: alice.id });
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toEqual([]);
		expect(await emailAt(workspace, alice)).toBeNull();
	});
});

describe("inbox push", () => {
	it("R13: carries the agent role with a quoted comment in the push and digest", async () => {
		const { workspace, as, pushed, sent } = await setup();
		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: true } });
		await as(triage, comment("comment-1", "I can take this."));
		const item = expect.objectContaining({
			actor: "Triage",
			actorIsAgent: true,
			comment: "I can take this.",
		});
		await vi.waitFor(() => expect(pushed.alice[0]?.items).toEqual([item]));
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice[0]?.items).toEqual([item]);
	});

	it("R13: still names an agent that has left as an agent", async () => {
		const { workspace, as, sent } = await setup();
		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: true } });
		await as(triage, comment("comment-1", "I can take this."));
		await workspace.removeMember(triage.id);
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice[0]?.items).toEqual([
			expect.objectContaining({ actor: "Triage", actorIsAgent: true }),
		]);
	});

	it("pushes news a person wants by email as it happens, once, and emails it all the same", async () => {
		const { workspace, update, pushed, sent } = await setup();
		await update(owner, { assigneeId: alice.id });
		await vi.waitFor(() => expect(pushed.alice).toHaveLength(1));
		expect(pushed.alice).toEqual([
			{
				workspace: LINK,
				member: { id: alice.id },
				items: [
					{
						issue: { key: "ENG-1", title: "Ship email" },
						event: { type: "assigned" },
						actor: "Olivia Owner",
						actorIsAgent: false,
						unread: 1,
						updatedAt: expect.any(Number),
						comment: null,
						statusName: null,
					},
				],
			},
		]);
		await alarm(workspace);
		expect(pushed.alice).toHaveLength(1);
		// Left unread on the phone, it is emailed as before.
		await later(workspace, EMAIL_DELAY_MS);
		await alarm(workspace);
		expect(sent.alice).toHaveLength(1);
	});

	it("pushes nothing a person wants in the inbox alone, nor news they read first", async () => {
		const { workspace, as, pushed } = await setup();
		await workspace.updateNotificationSettings(alice, { comment: "inbox" });
		await as(alice, { name: "issue.subscribe", args: { issueId: ISSUE_ID, subscribed: true } });
		await as(bob, comment("comment-1"));
		await alarm(workspace);
		expect(pushed.alice).toEqual([]);

		// Read in the same moment, before the alarm can run, the news is dealt with.
		await workspace.updateNotificationSettings(alice, { comment: "email" });
		await runInDurableObject(workspace, async (instance: WorkspaceDO) => {
			const write = async (member: MemberProfile, id: string, mutation: MutationInput) => {
				const result = await instance.mutate(member, `client-${member.id}`, id, mutation);
				if (!result.ok) throw new Error(result.message);
			};
			await write(bob, "m-push-1", comment("comment-2"));
			await write(alice, "m-push-2", {
				name: "inbox.update",
				args: { items: [{ issueId: ISSUE_ID, seen: Date.now() + 1000 }], patch: { read: true } },
			});
		});
		await alarm(workspace);
		expect(pushed.alice).toEqual([]);
	});

	it("drops pushes when no link to the workspace was recorded", async () => {
		const { workspace, update, pushed } = await setup({ link: false });
		await update(owner, { assigneeId: alice.id });
		await alarm(workspace);
		expect(pushed.alice).toEqual([]);
	});
});

it("notes the digests when every one fails in three runs, and not for one refused address", async () => {
	const { workspace, as } = await setup();
	const notes: boolean[] = [];
	let failure: Error | null = Object.assign(new Error("refused"), {
		code: "E_RECIPIENT_SUPPRESSED",
	});
	await runInDurableObject(workspace, async (instance: WorkspaceDO) => {
		const hook = instance as unknown as {
			sendInboxDigest(digest: InboxDigest): Promise<void>;
			sendPush(notice: PushNotice): Promise<void>;
			noteAlarmStep(step: string, failing: boolean): Promise<void>;
		};
		vi.spyOn(hook, "sendInboxDigest").mockImplementation(async () => {
			if (failure) throw failure;
		});
		vi.spyOn(hook, "sendPush").mockImplementation(async () => {});
		vi.spyOn(hook, "noteAlarmStep").mockImplementation(async (step, failing) => {
			if (step === "digests") notes.push(failing);
		});
	});
	vi.spyOn(console, "error").mockImplementation(() => {});
	let n = 0;
	const round = async () => {
		await as(owner, {
			name: "issue.update",
			args: {
				id: ISSUE_ID,
				baseVersion: whole((await workspace.snapshot(owner)).issues[0]).version,
				patch: { assigneeId: n++ % 2 === 0 ? alice.id : bob.id },
			},
		} as MutationInput);
		await as(owner, comment(`c-${n}`));
		await as(bob, comment(`b-${n}`));
		await later(workspace, EMAIL_INTERVAL_MS);
		await alarm(workspace);
		await settled(workspace);
	};

	// A refused address is its owner's, however often.
	for (let i = 0; i < 3; i++) await round();
	expect(notes).toEqual([]);

	failure = new Error("the email service is down");
	await round();
	await round();
	expect(notes).toEqual([]);
	// A run with nothing to send says nothing about whether sending works.
	await alarm(workspace);
	await round();
	expect(notes).toEqual([true]);

	// Nor does one after the step threw: the sends before it still failed.
	const probe = vi.spyOn(alarmStepProbe, "start").mockImplementation((name) => {
		if (name === "digests") throw new Error("a bad row");
	});
	await alarm(workspace);
	probe.mockRestore();
	expect(notes).toEqual([true, true]);
	await runInDurableObject(workspace, (_, state) => {
		state.storage.kv.delete("alarm-step-pause:digests");
	});
	await alarm(workspace);
	expect(notes).toEqual([true, true]);

	failure = null;
	await round();
	expect(notes).toEqual([true, true, false]);
});

it("notes the digests when one of several fails in three runs, and logs no address", async () => {
	const { workspace, as } = await setup();
	const notes: boolean[] = [];
	let sent = 0;
	await runInDurableObject(workspace, async (instance: WorkspaceDO) => {
		const hook = instance as unknown as {
			sendInboxDigest(digest: InboxDigest): Promise<void>;
			noteAlarmStep(step: string, failing: boolean): Promise<void>;
		};
		vi.spyOn(hook, "sendInboxDigest").mockImplementation(async ({ member }) => {
			if (member.id !== owner.id) {
				sent++;
				return;
			}
			throw Object.assign(new Error(`no mail for ${member.email}`), { code: "E_DELIVERY_FAILED" });
		});
		vi.spyOn(hook, "noteAlarmStep").mockImplementation(async (step, failing) => {
			if (step === "digests") notes.push(failing);
		});
	});
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	for (let n = 1; n <= 3; n++) {
		// The owner made the issue and bob is mentioned in it, so each run has an email for both.
		await as(alice, comment(`a-${n}`, `[@Bob](mention:${bob.id}) look`));
		await later(workspace, EMAIL_INTERVAL_MS);
		await alarm(workspace);
		await settled(workspace);
	}
	expect(sent).toBe(3);
	expect(notes).toEqual([true]);
	const lines = logged.mock.calls.filter(([line]) => line === "email: inbox digest not sent");
	expect(lines).toEqual(
		Array.from({ length: 3 }, () => [
			"email: inbox digest not sent",
			{ kind: "Error", code: "E_DELIVERY_FAILED" },
		]),
	);
	logged.mockRestore();
});
