import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTrack } from "./track-worker";

// Agents read attached files over MCP: `read_file` hands out a download address with a token for
// a header, the file's size and SHA-256. The gateway serves the file to that token alone, checking
// the member, their key and the object again on every request, ranges and resumes included.

const origin = "https://track.test";

let track: Awaited<ReturnType<typeof startTrack>>;

beforeAll(async () => {
	track = await startTrack(origin);
});

afterAll(async () => {
	await track?.dispose();
});

interface Person {
	id: string;
	name: string;
	email: string;
	cookie: string;
}

function authApi(path: string, init: { client: string; cookie?: string; body?: object }) {
	return track.fetch(`${origin}/api/auth${path}`, {
		method: init.body ? "POST" : "GET",
		headers: {
			origin,
			"cf-connecting-ip": init.client,
			...(init.body && { "content-type": "application/json" }),
			...(init.cookie && { cookie: init.cookie }),
		},
		body: init.body && JSON.stringify(init.body),
	});
}

async function ok<T>(response: Promise<Response>): Promise<T> {
	const settled = await response;
	if (!settled.ok) throw new Error(`${settled.status} ${await settled.text()}`);
	return (await settled.json()) as T;
}

async function signUp(client: string, name: string, email: string): Promise<Person> {
	const response = await authApi("/sign-up/email", {
		client,
		body: { name, email, password: "a-long-test-password" },
	});
	expect(response.status).toBe(200);
	const { user } = (await response.json()) as { user: { id: string } };
	const cookie = response.headers
		.getSetCookie()
		.map((each) => each.split(";")[0])
		.join("; ");
	return { id: user.id, name, email, cookie };
}

async function workspace(client: string, owner: Person, slug: string) {
	const { id } = await ok<{ id: string }>(
		authApi("/organization/create", { client, cookie: owner.cookie, body: { name: slug, slug } }),
	);
	const team = await track.mutate(
		id,
		{ id: owner.id, name: owner.name, email: owner.email, image: null, role: "owner" },
		{ name: "team.create", args: { id: crypto.randomUUID(), key: "ENG", name: "Engineering" } },
	);
	expect(team.ok).toBe(true);
	return id;
}

async function createAgent(client: string, admin: Person, organizationId: string) {
	return ok<{ agent: { id: string }; key: string }>(
		authApi("/agents/create", {
			client,
			cookie: admin.cookie,
			body: { organizationId, name: "Designer" },
		}),
	);
}

async function connect(key: string) {
	const mcp = new Client({ name: "designer", version: "1.0.0" });
	await mcp.connect(
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
			fetch: track.fetch,
			requestInit: { headers: { authorization: `Bearer ${key}` } },
		}),
	);
	return mcp;
}

interface Address {
	fileId: string;
	name: string;
	type: string;
	size: number;
	sha256: string;
	downloadUrl: string;
	downloadHeaders: Record<string, string>;
	method: string;
	expiresAt: string;
}

/** Uploads a file as an agent does, returning its path as the Markdown links it. */
async function attachFile(
	mcp: Client,
	slug: string,
	name: string,
	type: string,
	bytes: Uint8Array<ArrayBuffer>,
) {
	const result = await mcp.callTool({
		name: "attach_file",
		arguments: { workspace: slug, name, type, size: bytes.length },
	});
	expect(result.isError).toBeFalsy();
	const { uploadUrl, uploadHeaders } = result.structuredContent as {
		uploadUrl: string;
		uploadHeaders: Record<string, string>;
	};
	const stored = await track.fetch(uploadUrl, {
		method: "PUT",
		headers: { ...uploadHeaders, "content-type": type },
		body: bytes,
	});
	expect(stored.status).toBe(201);
	const linked = await mcp.callTool({
		name: "add_comment",
		arguments: {
			workspace: slug,
			key: "ENG-1",
			body: (result.structuredContent as { attachmentMarkdown: string }).attachmentMarkdown,
		},
	});
	expect(linked.isError).toBeFalsy();
	return { path: new URL(uploadUrl).pathname, uploadUrl, uploadHeaders };
}

function readFile(mcp: Client, slug: string, path: string, preview?: boolean) {
	return mcp.callTool({
		name: "read_file",
		arguments: { workspace: slug, key: "ENG-1", path, ...(preview !== undefined && { preview }) },
	});
}

async function addressOf(mcp: Client, slug: string, path: string) {
	const result = await readFile(mcp, slug, path);
	expect(result.isError).toBeFalsy();
	return result.structuredContent as unknown as Address;
}

/** A GET as an agent's shell sends it: no cookie, no Origin. */
function get(url: string, headers: Record<string, string>, method = "GET") {
	return track.fetch(url, { method, headers });
}

function hex(bytes: ArrayBuffer): string {
	return Buffer.from(bytes).toString("hex");
}

async function sha256(bytes: Uint8Array<ArrayBuffer> | string): Promise<string> {
	const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
	return hex(await crypto.subtle.digest("SHA-256", data));
}

/** Signs `fields` under a token purpose as the app does, so tests can make tokens it would not. */
async function signToken(purpose: string, fields: unknown[]): Promise<string> {
	const encoder = new TextEncoder();
	const secret = await crypto.subtle.importKey(
		"raw",
		encoder.encode(track.authSecret),
		"HKDF",
		false,
		["deriveKey"],
	);
	const key = await crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(purpose) },
		secret,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const payload = Buffer.from(encoder.encode(JSON.stringify(fields))).toString("base64url");
	const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`${purpose}:${payload}`));
	return `${payload}.${Buffer.from(mac).toString("base64url")}`;
}

function fieldsOf(token: string): unknown[] {
	return JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString());
}

const keyIdOf = async (secret: string) => {
	const row = await track.db
		.prepare("SELECT id FROM agent_key WHERE hash = ?")
		.bind(await sha256(secret))
		.first<{ id: string }>();
	return row?.id ?? "";
};

// The smallest PNG there is: one transparent pixel.
const PIXEL = Uint8Array.from(
	atob(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
	),
	(char) => char.charCodeAt(0),
);
// Not a real video: the gateway stores bytes and serves them by the type it was told.
const CLIP = new Uint8Array(4096).map((_, i) => i % 251);

describe("reading attached files over MCP", () => {
	let maya: Person;
	let acme: string;
	let globex: string;
	let agentKey: string;

	beforeAll(async () => {
		const client = "203.0.113.120";
		maya = await signUp(client, "Maya", "maya@read.test");
		acme = await workspace(client, maya, "acme-read");
		globex = await workspace(client, maya, "globex-read");
		agentKey = (await createAgent(client, maya, acme)).key;
		const mcp = await connect(agentKey);
		expect(
			(
				await mcp.callTool({
					name: "create_issue",
					arguments: { workspace: "acme-read", team: "ENG", title: "Attachments" },
				})
			).isError,
		).toBeFalsy();
		await mcp.close();
	});

	it("gives an agent with only its key the file, its size and its SHA-256", async () => {
		const mcp = await connect(agentKey);
		const { path } = await attachFile(mcp, "acme-read", "demo.mp4", "video/mp4", CLIP);
		const address = await addressOf(mcp, "acme-read", path);
		await mcp.close();

		expect(address).toMatchObject({
			name: "demo.mp4",
			type: "video/mp4",
			size: CLIP.length,
			sha256: await sha256(CLIP),
			method: "GET",
			downloadUrl: `${origin}${path}`,
		});
		const token = address.downloadHeaders["x-track-download"] ?? "";
		expect(token).toBeTruthy();
		expect(address.downloadUrl).not.toContain(token);
		const left = Date.parse(address.expiresAt) - Date.now();
		expect(left).toBeGreaterThan(9 * 60 * 1000);
		expect(left).toBeLessThanOrEqual(10 * 60 * 1000);
		// Workers Logs keep who read which file, and never the token.
		const logged = track.logs.filter((line) => line.message.includes('"file.read"'));
		expect(logged.at(-1)?.message).toContain(address.fileId);
		expect(track.logs.some((line) => line.message.includes(token))).toBe(false);

		const got = await get(address.downloadUrl, address.downloadHeaders);
		expect(got.status).toBe(200);
		expect(got.headers.get("content-type")).toBe("video/mp4");
		expect(got.headers.get("content-disposition")).toMatch(/^attachment; /);
		expect(got.headers.get("cache-control")).toBe("private, no-store");
		const bytes = new Uint8Array(await got.arrayBuffer());
		expect(bytes).toEqual(CLIP);
		expect(await sha256(bytes)).toBe(address.sha256);

		// A resume asks for the rest by range, and HEAD tells the size.
		const rest = await get(address.downloadUrl, {
			...address.downloadHeaders,
			range: "bytes=1000-",
		});
		expect(rest.status).toBe(206);
		expect(new Uint8Array(await rest.arrayBuffer())).toEqual(CLIP.slice(1000));
		const head = await get(address.downloadUrl, address.downloadHeaders, "HEAD");
		expect(head.headers.get("content-length")).toBe(String(CLIP.length));

		// Uploading streams straight to storage. Reading does not write a digest back.
		const metadata = await track.fileMetadata(`${acme}/${path.split("/")[4]}/demo.mp4`);
		expect(metadata?.uploadedBy).toBeTruthy();
		expect(metadata).not.toHaveProperty("sha256");
	});

	it("returns a small image in place for the caller alone when asked", async () => {
		const mcp = await connect(agentKey);
		const { path } = await attachFile(mcp, "acme-read", "shot.png", "image/png", PIXEL);
		const plain = await readFile(mcp, "acme-read", path);
		const shown = await readFile(mcp, "acme-read", path, true);
		const video = await attachFile(mcp, "acme-read", "clip.mp4", "video/mp4", CLIP);
		const notImage = await readFile(mcp, "acme-read", video.path, true);
		await mcp.close();

		expect(plain.content).toHaveLength(1);
		expect(shown.content).toEqual([
			{ type: "text", text: expect.any(String) },
			{ type: "image", data: Buffer.from(PIXEL).toString("base64"), mimeType: "image/png" },
		]);
		// The bytes are not repeated in the structured result or its text.
		expect(shown.structuredContent).not.toHaveProperty("preview");
		expect((shown.content as { text?: string }[])[0]?.text).not.toContain("iVBOR");
		expect((shown.structuredContent as unknown as Address).sha256).toBe(await sha256(PIXEL));
		expect(notImage.content).toHaveLength(1);
	});

	it("computes the digest of a legacy file without writing it", async () => {
		const fileId = crypto.randomUUID();
		const key = `${acme}/${fileId}/old.txt`;
		await track.putFile(key, new TextEncoder().encode("legacy"), "text/plain", {
			uploadedBy: maya.id,
		});
		const mcp = await connect(agentKey);
		await mcp.callTool({
			name: "update_issue",
			arguments: {
				workspace: "acme-read",
				key: "ENG-1",
				description: `[old](/api/files/${acme}/${fileId}/old.txt)`,
			},
		});
		const address = await addressOf(mcp, "acme-read", `/api/files/${acme}/${fileId}/old.txt`);
		await mcp.close();
		expect(address.sha256).toBe(await sha256("legacy"));
		expect(await track.fileMetadata(key)).toEqual({ uploadedBy: maya.id });
		const got = await get(address.downloadUrl, address.downloadHeaders);
		expect(await got.text()).toBe("legacy");
	});

	it("keeps upload and download addresses apart", async () => {
		const mcp = await connect(agentKey);
		const upload = await mcp.callTool({
			name: "attach_file",
			arguments: { workspace: "acme-read", name: "pair.txt", type: "text/plain", size: 4 },
		});
		const { uploadUrl, uploadHeaders } = upload.structuredContent as {
			uploadUrl: string;
			uploadHeaders: Record<string, string>;
		};
		const stored = await attachFile(
			mcp,
			"acme-read",
			"kept.txt",
			"text/plain",
			new TextEncoder().encode("kept"),
		);
		const address = await addressOf(mcp, "acme-read", stored.path);
		await mcp.close();
		const uploadToken = uploadHeaders["x-track-upload"] ?? "";
		const downloadToken = address.downloadHeaders["x-track-download"] ?? "";

		// An upload token reads nothing, in its own header or a download's.
		expect((await get(address.downloadUrl, { "x-track-upload": uploadToken })).status).toBe(403);
		expect((await get(address.downloadUrl, { "x-track-download": uploadToken })).status).toBe(403);
		// A download token stores nothing, in its own header or an upload's.
		const putWith = (headers: Record<string, string>) =>
			track.fetch(uploadUrl, {
				method: "PUT",
				headers: { ...headers, "content-type": "text/plain" },
				body: "pair",
			});
		expect((await putWith({ "x-track-download": downloadToken })).status).toBe(403);
		expect((await putWith({ "x-track-upload": downloadToken })).status).toBe(403);
		// Nor at the very file it was made for: the file stays as it was.
		const overwrite = await track.fetch(address.downloadUrl, {
			method: "PUT",
			headers: { ...address.downloadHeaders, "content-type": "text/plain" },
			body: "over",
		});
		expect(overwrite.status).toBe(403);
		expect(await overwrite.json()).toEqual({ error: "A download address cannot upload" });
		expect(await track.fileKeys(`${acme}/${new URL(uploadUrl).pathname.split("/")[4]}/`)).toEqual(
			[],
		);
		// The purposes differ, not only the fields: an upload-purpose token in a download's shape,
		// and a download-purpose token in an upload's shape, are both refused.
		const asDownload = await signToken("track-file-upload", fieldsOf(downloadToken));
		expect((await get(address.downloadUrl, { "x-track-download": asDownload })).status).toBe(403);
		const asUpload = await signToken("track-file-download", fieldsOf(uploadToken));
		expect((await putWith({ "x-track-upload": asUpload })).status).toBe(403);
		// The same shapes under their own purpose are taken, so the purpose refused them above.
		const sameDownload = await signToken("track-file-download", fieldsOf(downloadToken));
		expect((await get(address.downloadUrl, { "x-track-download": sameDownload })).status).toBe(200);
		// Each still does its own job.
		expect((await putWith({ "x-track-upload": uploadToken })).status).toBe(201);
		expect(await (await get(address.downloadUrl, address.downloadHeaders)).text()).toBe("kept");
	});

	it("refuses an altered, expired or misplaced address", async () => {
		const mcp = await connect(agentKey);
		const { path } = await attachFile(
			mcp,
			"acme-read",
			"notes.txt",
			"text/plain",
			new TextEncoder().encode("hello"),
		);
		const other = await attachFile(
			mcp,
			"acme-read",
			"other.txt",
			"text/plain",
			new TextEncoder().encode("other"),
		);
		const address = await addressOf(mcp, "acme-read", path);
		await mcp.close();
		const token = address.downloadHeaders["x-track-download"] ?? "";
		const fields = fieldsOf(token);
		const withToken = (value: string) => get(address.downloadUrl, { "x-track-download": value });

		const [, signature = ""] = token.split(".");
		const altered = Buffer.from(
			JSON.stringify(fields.map((value, i) => (i === 3 ? 6 : value))),
		).toString("base64url");
		expect((await withToken(`${altered}.${signature}`)).status).toBe(403);
		expect((await withToken("not-a-token")).status).toBe(403);
		const past = fields.map((value, i) => (i === 7 ? Math.floor(Date.now() / 1000) - 1 : value));
		expect((await withToken(await signToken("track-file-download", past))).status).toBe(403);
		// The same fields signed here are taken, so it was the expiry that refused the one above.
		expect((await withToken(await signToken("track-file-download", fields))).status).toBe(200);
		// A valid token for another file of the same workspace.
		expect((await get(`${origin}${other.path}`, address.downloadHeaders)).status).toBe(403);
		// A session never stands in for a failed address.
		expect(
			(await get(address.downloadUrl, { cookie: maya.cookie, "x-track-download": "forged" }))
				.status,
		).toBe(403);
	});

	it("answers another workspace's file, or a missing one, as not found", async () => {
		const mcp = await connect(agentKey);
		const elsewhere = await readFile(
			mcp,
			"acme-read",
			`/api/files/other-ws/${crypto.randomUUID()}/a.png`,
		);
		const missing = await readFile(
			mcp,
			"acme-read",
			`/api/files/${acme}/${crypto.randomUUID()}/a.png`,
		);
		const foreign = await readFile(
			mcp,
			"acme-read",
			`https://evil.test/api/files/${acme}/${crypto.randomUUID()}/a.png`,
		);
		const notMine = await readFile(
			mcp,
			"globex-read",
			`/api/files/${acme}/${crypto.randomUUID()}/a.png`,
		);
		await mcp.close();
		for (const result of [elsewhere, missing, foreign]) {
			expect(result.isError).toBe(true);
			expect(result.content).toEqual([{ type: "text", text: "File not found in this workspace." }]);
		}
		expect(notMine.content).toEqual([{ type: "text", text: "File not found in this workspace." }]);
	});

	it("never addresses another workspace's file, even one that exists", async () => {
		const path = `/api/files/${globex}/${crypto.randomUUID()}/secret.txt`;
		const stored = await track.fetch(`${origin}${path}`, {
			method: "PUT",
			headers: { cookie: maya.cookie, origin, "content-type": "text/plain" },
			body: "globex only",
		});
		expect(stored.status).toBe(201);
		const mcp = await connect(agentKey);
		const result = await readFile(mcp, "acme-read", path);
		await mcp.close();
		expect(result.content).toEqual([{ type: "text", text: "File not found in this workspace." }]);
	});

	it("previews only images up to 1 MB", async () => {
		const big = new Uint8Array(1024 * 1024 + 1);
		big.set(PIXEL);
		const mcp = await connect(agentKey);
		const { path } = await attachFile(mcp, "acme-read", "big.png", "image/png", big);
		const result = await readFile(mcp, "acme-read", path, true);
		await mcp.close();
		expect(result.isError).toBeFalsy();
		expect(result.content).toHaveLength(1);
		expect((result.structuredContent as unknown as Address).size).toBe(big.length);
	});

	it("serves nothing once the file behind an address changed", async () => {
		const mcp = await connect(agentKey);
		const { path } = await attachFile(
			mcp,
			"acme-read",
			"swap.txt",
			"text/plain",
			new TextEncoder().encode("first"),
		);
		const address = await addressOf(mcp, "acme-read", path);
		await mcp.close();
		const key = `${acme}/${path.split("/")[4]}/swap.txt`;
		// Same length, other bytes.
		await track.putFile(key, new TextEncoder().encode("other"), "text/plain", { uploadedBy: "x" });
		const refused = await get(address.downloadUrl, address.downloadHeaders);
		expect(refused.status).toBe(412);
		expect(await refused.json()).toEqual({
			error: "The file is not the one this address was made for",
		});
	});

	it("stops a download mid-way when the key is revoked or the member removed", async () => {
		const client = "203.0.113.121";
		const owner = await signUp(client, "Ines", "ines@read.test");
		const hooli = await workspace(client, owner, "hooli-read");
		const { key, agent } = await createAgent(client, owner, hooli);
		const other = await ok<{ key: { id: string }; secret: string }>(
			authApi("/agents/create-key", { client, cookie: owner.cookie, body: { agentId: agent.id } }),
		);
		const mcp = await connect(key);
		await mcp.callTool({
			name: "create_issue",
			arguments: { workspace: "hooli-read", team: "ENG", title: "Revocation" },
		});
		const { path } = await attachFile(mcp, "hooli-read", "big.mp4", "video/mp4", CLIP);
		const revoked = await addressOf(mcp, "hooli-read", path);
		await mcp.close();
		const mcpOther = await connect(other.secret);
		const kept = await addressOf(mcpOther, "hooli-read", path);
		await mcpOther.close();

		const first = await get(revoked.downloadUrl, {
			...revoked.downloadHeaders,
			range: "bytes=0-999",
		});
		expect(first.status).toBe(206);
		await ok(
			authApi("/agents/revoke-key", {
				client,
				cookie: owner.cookie,
				body: { keyId: await keyIdOf(key) },
			}),
		);
		const resumed = await get(revoked.downloadUrl, {
			...revoked.downloadHeaders,
			range: "bytes=1000-",
		});
		expect(resumed.status).toBe(404);
		expect(await resumed.json()).toEqual({ error: "Not found" });
		// The agent's other key still reads, until the agent leaves the workspace.
		expect((await get(kept.downloadUrl, kept.downloadHeaders)).status).toBe(200);
		await track.db
			.prepare("DELETE FROM member WHERE organization_id = ? AND user_id = ?")
			.bind(hooli, agent.id)
			.run();
		expect((await get(kept.downloadUrl, kept.downloadHeaders, "HEAD")).status).toBe(404);
	});

	it("lets a member's browser save a file instead of showing it, and keeps its cache", async () => {
		const mcp = await connect(agentKey);
		const { path } = await attachFile(mcp, "acme-read", "walk.mp4", "video/mp4", CLIP);
		await mcp.close();
		const shown = await track.fetch(`${origin}${path}`, { headers: { cookie: maya.cookie } });
		expect(shown.headers.get("content-disposition")).toMatch(/^inline; /);
		expect(shown.headers.get("cache-control")).toBe("private, no-cache");
		const saved = await track.fetch(`${origin}${path}?download=1`, {
			headers: { cookie: maya.cookie },
		});
		expect(saved.status).toBe(200);
		expect(saved.headers.get("content-disposition")).toMatch(/^attachment; filename="walk\.mp4"/);
		expect(new Uint8Array(await saved.arrayBuffer())).toEqual(CLIP);
		// Nobody else gets it either way.
		expect((await track.fetch(`${origin}${path}?download=1`)).status).toBe(401);
	});
});
