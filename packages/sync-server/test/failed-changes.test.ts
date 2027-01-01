import { runInDurableObject } from "cloudflare:test";
import { CHANGE_FAILED_MESSAGE, type MutationInput } from "@gateweave/track-protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MutationError, SyncClient } from "../../sync-client/src/client";
import type { Transport } from "../../sync-client/src/transport";
import { MEMBER_HEADER, type MemberProfile, SESSION_HEADER } from "../src";
import { type AlarmNote, changeRetry, type WorkspaceDO } from "../src/workspace-do";
import { freshWorkspace, SESSION, TestClient, type Workspace } from "./client";

// A change that hit an error of the server's own got no answer and left its socket open, so it
// stayed unsynced on that screen, and the error's text, which can hold a row, went to the logs.

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const TEAM_ID = "team-eng";
const DETAIL = "words of a row";

const waits = changeRetry.waits;
let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	changeRetry.waits = waits;
	vi.restoreAllMocks();
});

const issue = (id: string, title: string): MutationInput => ({
	name: "issue.create",
	args: { id, teamId: TEAM_ID, title, sortOrder: "a0" },
});
const comment = (id: string, issueId: string): MutationInput => ({
	name: "comment.create",
	args: { id, issueId, body: "Hello" },
});

async function setup() {
	const workspace = freshWorkspace();
	const client = await TestClient.live(workspace, owner);
	await client.apply({
		name: "team.create",
		args: { id: TEAM_ID, key: "ENG", name: "Engineering" },
	});
	const notes: [AlarmNote, boolean][] = [];
	await runInDurableObject(workspace, (instance: WorkspaceDO) => {
		const hook = instance as unknown as {
			noteAlarmStep(step: AlarmNote, failing: boolean): Promise<void>;
		};
		vi.spyOn(hook, "noteAlarmStep").mockImplementation(async (step, failing) => {
			notes.push([step, failing]);
		});
	});
	return { workspace, client, notes };
}

/** Has the database fail on every new issue titled "Stuck", or work again. */
function breakIssues(workspace: Workspace, broken: boolean) {
	return runInDurableObject(workspace, (_, state) => {
		state.storage.sql.exec("DROP TRIGGER IF EXISTS stuck");
		if (!broken) return;
		state.storage.sql.exec(
			`CREATE TRIGGER stuck BEFORE INSERT ON issues WHEN NEW.title = 'Stuck'
			BEGIN SELECT RAISE(ABORT, '${DETAIL}'); END`,
		);
	});
}

/** The app's own client, over the workspace's real sockets. */
function appClient(workspace: Workspace) {
	const counted = { connects: 0 };
	const refused: MutationError[] = [];
	const transport: Transport = {
		snapshot: async () => await workspace.snapshot(owner),
		probe: async () => {},
		connect(handlers) {
			counted.connects++;
			let socket: WebSocket | null = null;
			void workspace
				.fetch("https://workspace/socket", {
					headers: {
						Upgrade: "websocket",
						[MEMBER_HEADER]: owner.id,
						[SESSION_HEADER]: JSON.stringify(SESSION),
					},
				})
				.then((response) => {
					socket = response.webSocket;
					socket?.addEventListener("message", (event) => handlers.message(event.data as string));
					socket?.addEventListener("close", (event) => handlers.close(event.code, event.reason));
					socket?.accept();
					handlers.open();
				});
			return {
				send: (data) => socket?.send(data),
				close: (code, reason) => socket?.close(code, reason),
			};
		},
	};
	const client = new SyncClient({
		userId: owner.id,
		transport,
		onReject: (error) => refused.push(error),
		retry: { minDelay: 10, maxDelay: 20 },
	});
	return { client, counted, refused };
}

it("closes the socket, so that the change is sent again and goes through", async () => {
	const { workspace, client, notes } = await setup();
	await breakIssues(workspace, true);
	client.send({ type: "mutate", id: "m-1", mutation: issue("issue-1", "Stuck") });
	expect((await client.closed()).code).toBe(1011);
	expect(logged.mock.calls).toEqual([
		["sync: change issue.create failed (1 in a row)", { kind: expect.any(String) }],
	]);
	expect(JSON.stringify(logged.mock.calls)).not.toContain(DETAIL);

	await breakIssues(workspace, false);
	const again = await TestClient.live(workspace, owner, client.clientId);
	await again.apply(issue("issue-1", "Stuck"), "m-1");
	// One failure that passed is nobody's news.
	expect(notes).toEqual([]);
});

it("holds back what came after the change that failed, which may build on it", async () => {
	const { workspace, client } = await setup();
	await breakIssues(workspace, true);
	client.send({ type: "mutate", id: "m-1", mutation: issue("issue-1", "Stuck") });
	client.send({ type: "mutate", id: "m-2", mutation: comment("c-1", "issue-1") });
	expect((await client.closed()).code).toBe(1011);
	expect((await workspace.snapshot(owner)).comments).toEqual([]);

	await breakIssues(workspace, false);
	const again = await TestClient.live(workspace, owner, client.clientId);
	await again.apply(issue("issue-1", "Stuck"), "m-1");
	await again.apply(comment("c-1", "issue-1"), "m-2");
});

it("refuses a change that fails every time after a few slower tries, and tells its person", async () => {
	const { workspace, notes } = await setup();
	changeRetry.waits = [0, 150, 300, 450];
	await breakIssues(workspace, true);
	const { client, counted, refused } = appClient(workspace);
	await vi.waitFor(() => expect(client.getStatus().connection).toBe("live"));
	const started = Date.now();
	const stuck = client.mutate(issue("issue-1", "Stuck"));
	const fine = client.mutate(issue("issue-2", "Fine"));

	await expect(stuck).rejects.toThrow(CHANGE_FAILED_MESSAGE);
	// The client alone would come back every few milliseconds: the server makes the pauses.
	expect(Date.now() - started).toBeGreaterThanOrEqual(900);
	expect(counted.connects).toBe(5);
	expect(refused.map(({ mutation }) => mutation.name)).toEqual(["issue.create"]);
	// What the person did next is not held up for good.
	await fine;
	expect(client.getStatus()).toMatchObject({ connection: "live", pending: 0 });
	expect([...client.getState().issues.keys()]).toEqual(["issue-2"]);
	expect(counted.connects).toBe(5);

	// Told of, once the same change failed three times, and not taken back: it was refused.
	expect(new Set(notes.map(String))).toEqual(new Set(["changes,true"]));
	await client.close();
});

it("takes the note away when the change goes through after all", async () => {
	const { workspace, notes } = await setup();
	changeRetry.waits = [0, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10];
	await breakIssues(workspace, true);
	const { client, refused } = appClient(workspace);
	const saved = client.mutate(issue("issue-1", "Stuck"));
	await vi.waitFor(() => expect(notes).toContainEqual(["changes", true]), { interval: 5 });
	await breakIssues(workspace, false);
	await saved;
	await vi.waitFor(() => expect(notes.at(-1)).toEqual(["changes", false]));
	expect(refused).toEqual([]);
	await client.close();
});

it("keeps other people's changes going meanwhile", async () => {
	const { workspace, client } = await setup();
	const bob = await TestClient.live(workspace, { ...owner, id: "user-bob", name: "Bob" });
	await breakIssues(workspace, true);
	client.send({ type: "mutate", id: "m-1", mutation: issue("issue-1", "Stuck") });
	await bob.apply(issue("issue-2", "Fine"));
	expect((await client.closed()).code).toBe(1011);
	await bob.apply(comment("c-1", "issue-2"));
});
