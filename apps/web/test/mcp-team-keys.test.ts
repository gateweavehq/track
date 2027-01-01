import {
	type CallToolResult,
	Client,
	type OAuthClientInformationMixed,
	type OAuthClientProvider,
	type OAuthTokens,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTrack } from "./track-worker";

// A key limited to teams (AGT-385 point 2), against the built Worker and a real workspace object.
// A second team holds issues, comments, relations, a panel and projects, all marked with one word.
// Every tool the server lists for the key needs a case here, so a new tool fails this file until
// someone says what a limited key gets from it. No answer may carry the mark, the other team's key
// or its ids, and what is outside answers exactly as what does not exist.

const origin = "https://track.test";
const redirectUrl = "http://127.0.0.1:47199/callback";
const slug = "teams";
/** In every text of the other team, so one look finds a leak. */
const MARK = "zzhidden";

let track: Awaited<ReturnType<typeof startTrack>>;
let person: Client;
let agent: Client;
let ownerCookie = "";
let ownerEmail = "";
let ownerId = "";
let organizationId = "";
let agentId = "";
let agentKey = "";
let engTeamId = "";
let opsTeamId = "";
/** Ids of the other team's things, none of which a limited key may be told. */
const hidden: string[] = [];
let hiddenPanel = "";
let hiddenComment = "";
let hiddenRequest = "";

async function authApi(path: string, cookie: string | null, body?: object) {
	const response = await track.fetch(`${origin}/api/auth${path}`, {
		method: body ? "POST" : "GET",
		headers: {
			origin,
			...(body && { "content-type": "application/json" }),
			...(cookie && { cookie }),
		},
		body: body && JSON.stringify(body),
	});
	if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
	return response;
}

async function signUp(email: string) {
	const response = await authApi("/sign-up/email", null, {
		name: "Owner",
		email,
		password: "a-long-test-password",
	});
	const { user } = (await response.clone().json()) as { user: { id: string } };
	const cookie = response.headers
		.getSetCookie()
		.map((each) => each.split(";")[0])
		.join("; ");
	return { id: user.id, email, cookie };
}

/** An MCP client's OAuth state, kept in memory. */
class MemoryProvider implements OAuthClientProvider {
	client: OAuthClientInformationMixed | undefined;
	savedTokens: OAuthTokens | undefined;
	verifier = "";
	authorizationUrl: URL | undefined;

	get redirectUrl() {
		return redirectUrl;
	}
	get clientMetadata() {
		return {
			client_name: "Team keys test",
			redirect_uris: [redirectUrl],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		};
	}
	clientInformation() {
		return this.client;
	}
	saveClientInformation(client: OAuthClientInformationMixed) {
		this.client = client;
	}
	tokens() {
		return this.savedTokens;
	}
	saveTokens(tokens: OAuthTokens) {
		this.savedTokens = tokens;
	}
	saveCodeVerifier(verifier: string) {
		this.verifier = verifier;
	}
	codeVerifier() {
		return this.verifier;
	}
	redirectToAuthorization(url: URL) {
		this.authorizationUrl = url;
	}
}

/** Connects as the owner, through sign-in and consent, so every tool is open to the client. */
async function connectAsPerson(cookie: string): Promise<Client> {
	const provider = new MemoryProvider();
	const transport = () =>
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
			authProvider: provider,
			fetch: track.fetch,
		});
	const client = new Client({ name: "team-keys-test", version: "1.0.0" });
	await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
	const authorize = provider.authorizationUrl;
	if (!authorize) throw new Error("The client was never sent to authorize");
	authorize.searchParams.set("scope", "track offline_access");
	const toConsent = await track.fetch(authorize, {
		headers: { cookie, accept: "application/json" },
	});
	const consent = new URL(((await toConsent.json()) as { url: string }).url, origin);
	const decision = await authApi("/oauth2/consent", cookie, {
		accept: true,
		oauth_query: consent.search.slice(1),
	});
	const callback = new URL(((await decision.json()) as { url: string }).url);
	await transport().finishAuth(callback.searchParams);
	await client.connect(transport());
	return client;
}

async function connectWithKey(key: string): Promise<Client> {
	const client = new Client({ name: "limited", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
			fetch: track.fetch,
			requestInit: { headers: { authorization: `Bearer ${key}` } },
		}),
	);
	return client;
}

async function ask(client: Client, name: string, args: Record<string, unknown> = {}) {
	return (await client.callTool({
		name,
		arguments: name === "list_workspaces" ? args : { workspace: slug, ...args },
	})) as CallToolResult;
}

function textOf(result: CallToolResult): string {
	return result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

// The tools' outputs are read loosely, as clients do.
async function asPerson(name: string, args: Record<string, unknown> = {}): Promise<any> {
	const result = await ask(person, name, args);
	expect(result.isError, textOf(result)).not.toBe(true);
	return result.structuredContent;
}

function clean(text: string) {
	expect(text.toLowerCase()).not.toContain(MARK);
	expect(text).not.toMatch(/\bOPS\b/);
	for (const id of hidden) expect(text).not.toContain(id);
}

/** A call by the limited key that works, and says nothing of the other team. */
async function sees(name: string, args: Record<string, unknown> = {}): Promise<any> {
	const result = await ask(agent, name, args);
	expect(result.isError, textOf(result)).not.toBe(true);
	clean(textOf(result));
	return result.structuredContent;
}

/**
 * Naming something outside answers exactly as naming something that does not exist: the two
 * answers differ only where each repeats the name that was asked for.
 */
async function asMissing(
	name: string,
	args: (target: string) => Record<string, unknown>,
	outside: string,
	nowhere: string,
) {
	const there = await ask(agent, name, args(outside));
	const not = await ask(agent, name, args(nowhere));
	expect(there.isError, textOf(there)).toBe(true);
	expect(textOf(there).replaceAll(outside, "?")).toBe(textOf(not).replaceAll(nowhere, "?"));
}

/** Everything the person can read of the other team, to show a refused write wrote nothing. */
async function otherTeam(): Promise<string> {
	const found = await asPerson("search_issues", { team: "OPS", limit: 200 });
	const issues = [];
	for (const { key } of found.issues) {
		const { updatedAt: _, relations, subIssues, ...issue } = await asPerson("get_issue", { key });
		// The titles at the other end are the key's own to change; which issues are there is not.
		const ends = [...relations, ...subIssues].map((each) => `${each.relation} ${each.key}`);
		issues.push({ ...issue, ends });
	}
	const panel = await asPerson("get_panel", { panel: hiddenPanel });
	return JSON.stringify([issues.sort((a, b) => a.key.localeCompare(b.key)), panel]);
}

async function createKey(teamIds?: string[]) {
	const response = await authApi("/agents/create-key", ownerCookie, { agentId, teamIds });
	return (await response.json()) as { secret: string; key: { teamIds: string[] | null } };
}

beforeAll(async () => {
	track = await startTrack(origin);
	const owner = await signUp("team-keys-owner@example.com");
	ownerCookie = owner.cookie;
	ownerEmail = owner.email;
	ownerId = owner.id;
	organizationId = (
		(await (
			await authApi("/organization/create", owner.cookie, { name: "Teams", slug })
		).json()) as { id: string }
	).id;
	const member = { id: owner.id, name: "Owner", email: owner.email, image: null, role: "owner" };
	engTeamId = crypto.randomUUID();
	opsTeamId = crypto.randomUUID();
	for (const [id, key, name] of [
		[engTeamId, "ENG", "Engineering"],
		[opsTeamId, "OPS", `${MARK} team`],
	] as const) {
		const made = await track.mutate(organizationId, member, {
			name: "team.create",
			args: { id, key, name },
		});
		expect(made.ok).toBe(true);
	}
	hidden.push(opsTeamId);
	person = await connectAsPerson(owner.cookie);

	const created = (await (
		await authApi("/agents/create", owner.cookie, {
			organizationId,
			name: "Limited",
			teamIds: [engTeamId],
		})
	).json()) as { agent: { id: string }; key: string };
	agentId = created.agent.id;
	agentKey = created.key;

	await asPerson("create_project", { name: "Ours" });
	await asPerson("create_project", { name: `Mixed ${MARK}`, description: MARK });
	await asPerson("create_project", { name: `Theirs ${MARK}`, description: MARK });
	await asPerson("create_issue", { team: "ENG", title: "Visible one", project: "Ours" });
	await asPerson("create_issue", { team: "ENG", title: "Visible two" });
	await asPerson("create_issue", { team: "ENG", title: "Shared", project: `Mixed ${MARK}` });
	await asPerson("create_issue", {
		team: "OPS",
		title: `${MARK} parent`,
		description: `${MARK} secretword`,
		project: `Theirs ${MARK}`,
		assignee: ownerEmail,
	});
	await asPerson("create_issue", {
		team: "OPS",
		title: `${MARK} second`,
		project: `Mixed ${MARK}`,
		intake: true,
	});
	for (const project of [`Mixed ${MARK}`, `Theirs ${MARK}`]) {
		await asPerson("post_project_update", { project, health: "off_track", body: MARK });
	}
	// Across the line, both ways: a parent, a relation and a request to the agent.
	await asPerson("update_issue", { key: "ENG-2", parent: "OPS-1" });
	await asPerson("link_issues", { key: "ENG-1", relation: "blocks", to: "OPS-1" });
	hiddenComment = (await asPerson("add_comment", { key: "OPS-1", body: `${MARK} comment` })).id;
	hiddenRequest = (
		await asPerson("add_comment", {
			key: "OPS-1",
			body: `${MARK} question`,
			type: "question",
			requires_reply: true,
			waiting_on: [agentId],
		})
	).id;
	hiddenPanel = (
		await asPerson("open_panel", {
			key: "OPS-1",
			seats: [agentId],
			deadline: new Date(Date.now() + 86_400_000).toISOString(),
		})
	).id;
	hidden.push(hiddenComment, hiddenRequest, hiddenPanel);

	agent = await connectWithKey(agentKey);
});

afterAll(async () => {
	await agent?.close();
	await person?.close();
	await track?.dispose();
});

/** What a limited key gets from each tool. */
const CASES: Record<string, () => Promise<void>> = {
	async list_workspaces() {
		await sees("list_workspaces");
	},
	async get_workspace() {
		const workspace = await sees("get_workspace");
		expect(workspace.teams.map((team: { key: string }) => team.key)).toEqual(["ENG"]);
		expect(workspace.projects.map((project: { name: string }) => project.name)).toEqual(["Ours"]);
	},
	async search_issues() {
		const all = await sees("search_issues", { limit: 200 });
		expect(all.issues.map((issue: { key: string }) => issue.key).sort()).toEqual([
			"ENG-1",
			"ENG-2",
			"ENG-3",
		]);
		expect((await sees("search_issues", { text: "secretword" })).issues).toEqual([]);
		expect((await sees("search_issues", { intake: true })).issues).toEqual([]);
		// Pages count the key's issues only.
		const page = await sees("search_issues", { limit: 3 });
		expect(page.nextCursor).toBeNull();
		await asMissing("search_issues", (team) => ({ team }), "OPS", "NOPE");
		await asMissing("search_issues", (project) => ({ project }), `Theirs ${MARK}`, "Nowhere");
		await asMissing("search_issues", (parent) => ({ parent }), "OPS-1", "ENG-999");
	},
	async list_changes() {
		const first = await sees("list_changes");
		const all = await sees("list_changes", { since: 0, limit: 50 });
		const changes = all.reset ? first.changes : all.changes;
		for (const change of changes) expect(change.key).toMatch(/^ENG-/);
		// From just before the other team's writes, the page holds only the key's own.
		const since = first.cursor;
		await asPerson("add_comment", { key: "OPS-1", body: `${MARK} later` });
		await asPerson("add_comment", { key: "ENG-1", body: "later" });
		const after = await sees("list_changes", { since, limit: 1 });
		expect(after.changes.map((change: { key: string }) => change.key)).toEqual(["ENG-1"]);
		expect(after.hasMore).toBe(false);
	},
	async list_waiting() {
		expect((await sees("list_waiting")).items).toEqual([]);
		await asMissing("list_waiting", (after) => ({ after }), hiddenRequest, "no-such-comment");
	},
	async get_issue() {
		await asMissing("get_issue", (key) => ({ key }), "OPS-1", "ENG-999");
		const one = await sees("get_issue", { key: "ENG-1" });
		expect(one.relations).toEqual([]);
		expect((await sees("get_issue", { key: "ENG-2" })).parent).toBeNull();
		expect((await sees("get_issue", { key: "ENG-3" })).project).toBeNull();
	},
	async create_issue() {
		const before = await otherTeam();
		await asMissing("create_issue", (team) => ({ team, title: "x" }), "OPS", "NOPE");
		const titled = (extra: object) => ({ team: "ENG", title: "x", ...extra });
		await asMissing("create_issue", (parent) => titled({ parent }), "OPS-1", "ENG-999");
		await asMissing("create_issue", (project) => titled({ project }), `Mixed ${MARK}`, "Nowhere");
		await sees("create_issue", { team: "ENG", title: "Made by the key", project: "Ours" });
		expect(await otherTeam()).toBe(before);
	},
	async update_issue() {
		const before = await otherTeam();
		await asMissing("update_issue", (key) => ({ key, title: "x" }), "OPS-1", "ENG-999");
		await asMissing("update_issue", (parent) => ({ key: "ENG-1", parent }), "OPS-1", "ENG-999");
		await asMissing(
			"update_issue",
			(project) => ({ key: "ENG-1", project }),
			`Theirs ${MARK}`,
			"Nowhere",
		);
		await sees("update_issue", { key: "ENG-1", title: "Renamed" });
		expect(await otherTeam()).toBe(before);
	},
	async link_issues() {
		const before = await otherTeam();
		await asMissing(
			"link_issues",
			(to) => ({ key: "ENG-1", relation: "related", to }),
			"OPS-1",
			"ENG-999",
		);
		const linked = await sees("link_issues", { key: "ENG-1", relation: "related", to: "ENG-2" });
		expect(linked.relations).toHaveLength(1);
		expect(await otherTeam()).toBe(before);
	},
	async unlink_issues() {
		const before = await otherTeam();
		await asMissing("unlink_issues", (from) => ({ key: "ENG-1", from }), "OPS-1", "ENG-999");
		await sees("unlink_issues", { key: "ENG-1", from: "ENG-2" });
		expect(await otherTeam()).toBe(before);
	},
	async triage_request() {
		const before = await otherTeam();
		await asMissing("triage_request", (key) => ({ key, decision: "accept" }), "OPS-2", "ENG-999");
		expect(await otherTeam()).toBe(before);
	},
	async open_panel() {
		const deadline = new Date(Date.now() + 86_400_000).toISOString();
		await asMissing(
			"open_panel",
			(key) => ({ key, seats: [agentId], deadline }),
			"OPS-1",
			"ENG-999",
		);
	},
	async submit_position() {
		const before = await otherTeam();
		// The key's agent holds a seat on it, and still gets the answer of no panel.
		await asMissing(
			"submit_position",
			(panel) => ({ panel, body: "x" }),
			hiddenPanel,
			"no-such-panel",
		);
		expect(await otherTeam()).toBe(before);
	},
	async get_panel() {
		await asMissing("get_panel", (panel) => ({ panel }), hiddenPanel, "no-such-panel");
	},
	async add_comment() {
		const before = await otherTeam();
		await asMissing("add_comment", (key) => ({ key, body: "x" }), "OPS-1", "ENG-999");
		// Answering the other team's request from an issue of its own would close it.
		const answer = (ack_of: string) => ({
			key: "ENG-1",
			body: "x",
			type: "status",
			requires_reply: false,
			waiting_on: [],
			ack_of,
		});
		await asMissing("add_comment", answer, hiddenRequest, "no-such-comment");
		await sees("add_comment", { key: "ENG-1", body: "from the key" });
		expect(await otherTeam()).toBe(before);
	},
	async read_file() {
		const read = (key: string, path: string, workspace = slug) =>
			ask(agent, "read_file", { key, path, workspace });
		const missing = {
			isError: true,
			content: [{ type: "text", text: "File not found in this workspace." }],
		};
		const upload = async (type: string, body: Uint8Array<ArrayBuffer>) => {
			const file = await asPerson("attach_file", { name: "agent sample", type, size: body.length });
			const response = await track.fetch(file.uploadUrl, {
				method: "PUT",
				headers: { ...file.uploadHeaders, "Content-Type": type },
				body,
			});
			expect(response.ok).toBe(true);
			return { path: new URL(file.uploadUrl).pathname, body: file.attachmentMarkdown };
		};
		const text = await upload("text/plain", new TextEncoder().encode("untrusted sample"));
		expect(await read("ENG-1", text.path)).toMatchObject(missing);
		const comment = await asPerson("add_comment", { key: "ENG-1", body: text.body });
		const address = (await read("ENG-1", text.path)).structuredContent as {
			downloadUrl: string;
			downloadHeaders: Record<string, string>;
		};
		const get = () => track.fetch(address.downloadUrl, { headers: address.downloadHeaders });
		expect(await (await get()).text()).toBe("untrusted sample");
		const setScope = async (ids: string[]) =>
			track.db
				.prepare("UPDATE agent_key SET team_ids = ? WHERE start = ?")
				.bind(JSON.stringify(ids), agentKey.slice(0, 12))
				.run();
		try {
			await setScope([]);
			expect((await get()).status).toBe(404);
		} finally {
			await setScope([engTeamId]);
		}
		expect(await read("ENG-1", text.path, "other-workspace")).toMatchObject(missing);
		expect(await read("ENG-2", text.path)).toMatchObject(missing);
		await asPerson("update_comment", { key: "ENG-1", id: comment.id, body: "removed" });
		expect((await get()).status).toBe(404);
		expect(await read("ENG-1", text.path)).toMatchObject(missing);
		await asPerson("add_comment", { key: "OPS-1", body: text.body });
		expect(await read("OPS-1", text.path)).toMatchObject(missing);
		// Copying a private link to a visible issue must not expand a key's grant.
		await asPerson("add_comment", { key: "ENG-1", body: text.body });
		expect(await read("ENG-1", text.path)).toMatchObject(missing);
		// A private reference can use a full URL, a title and an equivalent filename encoding.
		const shared = await upload("text/plain", new TextEncoder().encode("sample"));
		await asPerson("add_comment", { key: "ENG-1", body: shared.body });
		const issued = (await read("ENG-1", shared.path)).structuredContent as typeof address;
		await asPerson("add_comment", {
			key: "OPS-1",
			body: `[private](${origin}${shared.path.replace("/agent", "/%61gent")} "report")`,
		});
		expect(await read("ENG-1", shared.path)).toMatchObject(missing);
		expect(
			(await track.fetch(issued.downloadUrl, { headers: issued.downloadHeaders })).status,
		).toBe(404);
		const other = text.path.replace(/^\/api\/files\/[^/]+/, "/api/files/other");
		await asPerson("add_comment", { key: "ENG-1", body: "[other](" + other + ")" });
		expect(await read("ENG-1", other)).toMatchObject(missing);
	},
	async attach_file() {
		// A file is no team's until a description or a comment names it.
		await sees("attach_file", { name: "shot.png", type: "image/png", size: 4 });
	},
	async update_comment() {
		const before = await otherTeam();
		await asMissing(
			"update_comment",
			(key) => ({ key, id: hiddenComment, body: "x" }),
			"OPS-1",
			"ENG-999",
		);
		await asMissing(
			"update_comment",
			(id) => ({ key: "ENG-1", id, body: "x" }),
			hiddenComment,
			"no-such-comment",
		);
		expect(await otherTeam()).toBe(before);
	},
	async create_label() {
		const result = await ask(agent, "create_label", { name: "from-the-key" });
		expect(result.isError).toBe(true);
		clean(textOf(result));
		expect((await asPerson("get_workspace")).labels).toEqual([]);
	},
	async create_team() {
		// A key that is taken and one that is free are refused alike.
		await asMissing("create_team", (key) => ({ name: "New", key }), "OPS", "NEW");
	},
	async create_project() {
		const result = await ask(agent, "create_project", { name: "From the key" });
		expect(result.isError).toBe(true);
		clean(textOf(result));
	},
	async update_project() {
		await asMissing(
			"update_project",
			(project) => ({ project, status: "completed" }),
			`Theirs ${MARK}`,
			"Nowhere",
		);
		const result = await ask(agent, "update_project", { project: "Ours", status: "completed" });
		expect(result.isError).toBe(true);
	},
	async post_project_update() {
		const post = (project: string) => ({ project, health: "on_track", body: "x" });
		await asMissing("post_project_update", post, `Theirs ${MARK}`, "Nowhere");
		await asMissing("post_project_update", post, `Mixed ${MARK}`, "Nowhere");
		await sees("post_project_update", post("Ours"));
	},
	async list_project_updates() {
		await asMissing(
			"list_project_updates",
			(project) => ({ project }),
			`Theirs ${MARK}`,
			"Nowhere",
		);
		await sees("list_project_updates", { project: "Ours" });
	},
	async get_insights() {
		await asMissing("get_insights", (team) => ({ team }), "OPS", "NOPE");
		await asMissing("get_insights", (project) => ({ project }), `Mixed ${MARK}`, "Nowhere");
		const team = await sees("get_insights", { team: "ENG" });
		expect(team.openByTeam.map((each: { team: string }) => each.team)).not.toContain("OPS");
		await sees("get_insights", { project: "Ours" });
	},
};

describe("a key limited to one team", () => {
	it("has a case for every tool the server lists for it", async () => {
		const { tools } = await agent.listTools();
		expect(Object.keys(CASES).sort()).toEqual(tools.map((tool) => tool.name).sort());
	});

	it.each(Object.keys(CASES))("%s stays inside the team", async (name) => {
		await CASES[name]?.();
	});

	it("reads only the team's changes over /changes", async () => {
		const response = await track.fetch(`${origin}/changes?since=0&limit=50`, {
			headers: { authorization: `Bearer ${agentKey}` },
		});
		expect(response.status).toBe(200);
		const page = (await response.clone().json()) as { reset: boolean; changes: unknown[] };
		expect(page.reset).toBe(false);
		expect(page.changes.length).toBeGreaterThan(0);
		clean(await response.text());
	});

	it("is not told the ids of other teams' comments in a routing", async () => {
		const request = async (key: string, waitingOn: string) =>
			(
				await asPerson("add_comment", {
					key,
					body: "who takes this?",
					type: "question",
					requires_reply: true,
					waiting_on: [waitingOn],
				})
			).id as string;
		const answered = await request("OPS-1", ownerId);
		const replaced = await request("OPS-1", ownerId);
		const notMine = await request("OPS-1", agentId);
		hidden.push(answered, replaced, notMine);
		const since = (await sees("list_changes")).cursor;
		// Three comments of the key's team, each naming a request of the other team.
		const status = { key: "ENG-1", type: "status", requires_reply: false, waiting_on: [] };
		for (const target of [{ ack_of: answered }, { supersedes: replaced }, { ack_of: notMine }]) {
			await asPerson("add_comment", { ...status, body: "done", ...target });
		}

		await sees("get_issue", { key: "ENG-1" });
		const changes = await sees("list_changes", { since, limit: 50 });
		expect(changes.changes).toHaveLength(3);
		const response = await track.fetch(`${origin}/changes?since=${since}&limit=50`, {
			headers: { authorization: `Bearer ${agentKey}` },
		});
		clean(await response.text());

		// A key without a limit reads them as before.
		const whole = [
			await asPerson("get_issue", { key: "ENG-1" }),
			await asPerson("list_changes", { since, limit: 50 }),
		];
		for (const read of whole) {
			const text = JSON.stringify(read);
			expect(text).toContain(`"ack_of":"${answered}"`);
			expect(text).toContain(`"supersedes":"${replaced}"`);
			expect(text).toContain(`"rejected_ack_of":"${notMine}"`);
		}
	});

	it("has no work runs", async () => {
		const response = await track.fetch(`${origin}/api/work-runs/find`, {
			method: "POST",
			headers: { authorization: `Bearer ${agentKey}`, "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(404);
	});
});

describe("the choice of teams", () => {
	it("is listed with each key, and a key without one still reaches every team", async () => {
		const unlimited = await createKey();
		expect(unlimited.key.teamIds).toBeNull();
		const client = await connectWithKey(unlimited.secret);
		const found = await ask(client, "get_issue", { key: "OPS-1" });
		expect(found.isError, textOf(found)).not.toBe(true);
		await client.close();

		const listed = (await (
			await authApi(`/agents/list?organizationId=${organizationId}`, ownerCookie)
		).json()) as { keys: { teamIds: string[] | null }[] }[];
		expect(listed.flatMap((each) => each.keys.map((key) => key.teamIds))).toEqual([
			[engTeamId],
			null,
		]);
	});

	it("refuses an empty list", async () => {
		await expect(createKey([])).rejects.toThrow(/400/);
	});

	it("reaches nothing when the stored list cannot be read", async () => {
		const made = await createKey([engTeamId]);
		await track.db
			.prepare("UPDATE agent_key SET team_ids = 'broken' WHERE start = ?")
			.bind(made.secret.slice(0, 12))
			.run();
		const client = await connectWithKey(made.secret);
		expect((await ask(client, "search_issues")).structuredContent).toMatchObject({ issues: [] });
		await client.close();
	});
});
