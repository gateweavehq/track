import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { afterEach, expect, it, vi } from "vitest";
import { type Figures, figuresFor } from "./figures";
import { createTrackServer, type TrackAccess, type WorkspaceAccess } from "./tools";

const settings = {
	POSTHOG_MCP_PROJECT_TOKEN: "project-token",
	POSTHOG_MCP_HOST: "https://capture.example",
	POSTHOG_MCP_WORKSPACE: "acme",
};
const access: TrackAccess = {
	origin: "https://track.example.com",
	workspaces: async () => [{ slug: "acme", name: "private-name", role: "owner" }],
	workspace: async (slug) =>
		slug === "acme"
			? ({
					slug,
					waiting: async () => {
						throw new Error("private-exception");
					},
				} as unknown as WorkspaceAccess)
			: null,
};

function connect(figures?: Figures, backend: TrackAccess = access) {
	return connectServer(() => createTrackServer(backend, { figures }));
}

async function connectServer(create: () => ReturnType<typeof createTrackServer>) {
	const handler = createMcpHandler(create);
	const client = new Client({ name: "private-client", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL("https://track.example.com/mcp"), {
			fetch: (url, init) => handler.fetch(new Request(url, init)),
		}),
	);
	return client;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("sends one content-free event for a call in the named workspace, none for others", async () => {
	const pending: Promise<void>[] = [];
	// As Workers do: "error" is refused before anything is sent.
	const send = vi.fn(async (_url: URL, init: RequestInit) => {
		if (init.redirect === "error") throw new TypeError("Invalid redirect value.");
		return new Response(null);
	});
	vi.stubGlobal("fetch", send);
	const client = await connect(figuresFor(settings, (p) => pending.push(p)));
	await client.callTool({ name: "list_workspaces", arguments: {} });
	await client.callTool({ name: "list_waiting", arguments: { workspace: "private-other" } });
	const failed = await client.callTool({ name: "list_waiting", arguments: { workspace: "acme" } });
	expect(failed.isError).toBe(true);
	await Promise.all(pending);

	expect(send).toHaveBeenCalledTimes(1);
	const [url, init] = send.mock.calls[0] ?? [];
	expect(String(url)).toBe("https://capture.example/batch/");
	const body = String(init?.body);
	expect(body).not.toMatch(/private|acme/);
	const { event, properties } = JSON.parse(body).batch[0];
	expect(event).toBe("$mcp_tool_call");
	expect(Object.keys(properties).sort()).toEqual([
		"$mcp_client_name",
		"$mcp_duration_ms",
		"$mcp_error_type",
		"$mcp_is_error",
		"$mcp_server_name",
		"$mcp_source",
		"$mcp_tool_name",
		"$process_person_profile",
		"$session_id",
		"distinct_id",
	]);
	expect(properties).toMatchObject({
		$mcp_tool_name: "list_waiting",
		$mcp_is_error: true,
		$mcp_client_name: "other",
		$process_person_profile: false,
	});
});

it.each(["POSTHOG_MCP_PROJECT_TOKEN", "POSTHOG_MCP_HOST", "POSTHOG_MCP_WORKSPACE"])(
	"stays off without %s",
	(name) => {
		expect(figuresFor({ ...settings, [name]: " " }, () => {})).toBeUndefined();
	},
);

it.each(["http://capture.example", "https://capture.example/x", "https://a:b@capture.example"])(
	"stays off with the address %s",
	(host) => {
		expect(figuresFor({ ...settings, POSTHOG_MCP_HOST: host }, () => {})).toBeUndefined();
	},
);

it("keeps the answer when measuring or sending fails", async () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const broken = await connect(() => {
		throw new Error("observer failed");
	});
	const answer = await broken.callTool({ name: "list_workspaces", arguments: {} });
	expect(answer.isError).not.toBe(true);

	const pending: Promise<void>[] = [];
	vi.stubGlobal("fetch", async () => new Response("private", { status: 503 }));
	figuresFor(settings, (p) => pending.push(p))?.({
		workspace: "acme",
		tool: "list_waiting",
		client: "Cursor",
		duration: 1,
	});
	await Promise.all(pending);
	expect(warn.mock.calls).toEqual([["PostHog MCP export failed"]]);
});

it("keeps all tools usable with no schema changes or requests when PostHog is disabled", async () => {
	const send = vi.fn();
	vi.stubGlobal("fetch", send);
	const wait = vi.fn();
	const figures = figuresFor({ ...settings, POSTHOG_DISABLED: "1" }, wait);
	expect(figures).toBeUndefined();
	const client = await connect(figures);
	try {
		const { tools } = await client.listTools();
		expect(tools.length).toBeGreaterThan(0);
		for (const { inputSchema } of tools)
			expect(inputSchema.properties).not.toHaveProperty("llm_model");
		const result = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(result.isError).not.toBe(true);
		await client.callTool({ name: "list_waiting", arguments: { workspace: "acme" } });
		expect(wait).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	} finally {
		await client.close();
	}
});

it("ignores a cached model argument after opt-out without relaxing other inputs", async () => {
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null));
	vi.stubGlobal("fetch", send);
	const pending: Promise<void>[] = [];
	const wait = (task: Promise<void>) => pending.push(task);
	const inputs: unknown[] = [];
	const waiting = vi.fn(async () => ({ items: [], nextCursor: null }));
	const backend = {
		...access,
		readOnly: { scope: "track:read" },
		workspace: async (slug: string) => ({ slug, waiting }) as unknown as WorkspaceAccess,
	};
	let figures = figuresFor(settings, wait);
	const client = await connectServer(() =>
		createTrackServer(backend, {
			figures,
			observeTool: (_name, input, call) => {
				inputs.push(input);
				return call();
			},
		}),
	);
	try {
		const name = "list_waiting";
		const cached = { workspace: "acme", llm_model: "gpt-5.4" };
		const listed = (await client.listTools()).tools.find((tool) => tool.name === name);
		expect(listed?.inputSchema.properties).toHaveProperty("llm_model");

		figures = figuresFor({ ...settings, POSTHOG_DISABLED: "1" }, wait);
		const result = await client.callTool({ name, arguments: cached });
		expect(result.isError).not.toBe(true);
		expect(inputs).toStrictEqual([{ workspace: "acme" }]);
		const invalid = await client.callTool({ name, arguments: { ...cached, extra: true } });
		expect(invalid.isError).toBe(true);
		expect(invalid.content).toEqual([
			{
				type: "text",
				text: expect.stringContaining('Unknown field "extra". list_waiting accepts:'),
			},
		]);
		const malformed = await client.callTool({ name, arguments: { ...cached, llm_model: {} } });
		expect(malformed.isError).toBe(true);
		await expect(client.callTool({ name: "create_issue", arguments: cached })).rejects.toThrow(
			"Tool create_issue not found",
		);
		expect(waiting).toHaveBeenCalledTimes(1);
		for (const { inputSchema } of (await client.listTools()).tools)
			expect(inputSchema.properties).not.toHaveProperty("llm_model");
		expect(pending).toHaveLength(0);
		expect(send).not.toHaveBeenCalled();

		figures = figuresFor(settings, wait);
		const resumed = await client.callTool({ name, arguments: cached });
		expect(resumed.isError).not.toBe(true);
		expect(inputs).toStrictEqual([{ workspace: "acme" }, { workspace: "acme" }]);
		await Promise.all(pending);
		expect(send).toHaveBeenCalledTimes(1);
		const body = JSON.parse(String(send.mock.calls[0]?.[1].body));
		expect(body.batch).toMatchObject([
			{ properties: { $mcp_llm_model: cached.llm_model, $mcp_llm_model_source: "self_reported" } },
		]);
	} finally {
		await client.close();
	}
});

it("lists an optional model argument only when opted in and keeps tool requirements intact", async () => {
	const pending: Promise<void>[] = [];
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null));
	vi.stubGlobal("fetch", send);
	const backend = { ...access, agentReports: true };
	const plain = await connect(undefined, backend);
	const observed = await connect(
		figuresFor(settings, (p) => pending.push(p)),
		backend,
	);
	try {
		const original = (await plain.listTools()).tools;
		const advertised = (await observed.listTools()).tools;
		expect(advertised.map((t) => t.name)).toEqual(original.map((t) => t.name));
		expect(advertised.map((tool) => tool.name)).toContain("report_problem");
		for (const [index, tool] of advertised.entries()) {
			const before = original[index]?.inputSchema;
			const fields = tool.inputSchema.properties ?? {};
			expect(before?.properties ?? {}).not.toHaveProperty("llm_model");
			expect(fields.llm_model, tool.name).toMatchObject({ type: "string" });
			expect(Object.keys(fields).sort(), tool.name).toEqual(
				[...Object.keys(before?.properties ?? {}), "llm_model"].sort(),
			);
			expect(tool.inputSchema.required ?? []).toEqual(before?.required ?? []);
		}
		await Promise.all(pending);
		expect(send).not.toHaveBeenCalled();
	} finally {
		await Promise.all([plain.close(), observed.close()]);
	}
});

it("pairs overlapping calls without attributing another workspace or exposing extra inputs", async () => {
	const pending: Promise<void>[] = [];
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null));
	vi.stubGlobal("fetch", send);
	const waiting = vi.fn(async () => ({ items: [], nextCursor: null }));
	const client = await connect(
		figuresFor(settings, (p) => pending.push(p)),
		{
			...access,
			workspace: async (slug) => ({ slug, waiting }) as unknown as WorkspaceAccess,
		},
	);
	try {
		const call = (workspace: string, model: string) =>
			client.callTool({
				name: "list_waiting",
				arguments: { workspace, llm_model: model },
			});
		const results = await Promise.all([
			call("acme", "claude-sonnet-4-5"),
			call("private-other", "gpt-5.4"),
			call("acme", "gpt-5.3-codex"),
		]);
		for (const result of results) expect(result.isError).not.toBe(true);
		expect(waiting).toHaveBeenCalledTimes(3);
		await Promise.all(pending);
		expect(send).toHaveBeenCalledTimes(2);
		const calls = send.mock.calls.map(
			([, init]) => JSON.parse(String(init.body)).batch[0].properties,
		);
		expect(calls.map((p) => p.$mcp_llm_model).sort()).toEqual([
			"claude-sonnet-4-5",
			"gpt-5.3-codex",
		]);
		expect(calls.every((p) => p.$mcp_is_error === false)).toBe(true);
	} finally {
		await client.close();
	}
});

it("attributes calls on fresh HTTP servers and sends only the selected model and source", async () => {
	const pending: Promise<void>[] = [];
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null));
	vi.stubGlobal("fetch", send);
	const client = await connect(figuresFor(settings, (p) => pending.push(p)));
	try {
		const cases = [
			{ model: "gpt-5.3-codex", reported: "claude-sonnet-4-5", source: "client_metadata" },
			{ model: undefined, reported: "claude-sonnet-4-5", source: "self_reported" },
			{ model: "gpt-6.1-sol", reported: undefined, source: "client_metadata" },
			{ model: "openai/gpt-9.96-luna", reported: "gpt-5.4", source: undefined },
			{ model: undefined, reported: "gpt-9.97-luna", source: undefined },
			{ model: "claude-sonnet-9-9", reported: undefined, source: undefined },
			{ model: undefined, reported: "gemini-9.8-flash", source: undefined },
			{ model: "anthropic/gpt-5.4", reported: undefined, source: undefined },
			{ model: "models/gpt-5.4", reported: undefined, source: undefined },
			{ model: "models/gemini-2.5-flash", reported: undefined, source: "client_metadata" },
			{ model: "gpt-6-luna", reported: undefined, source: "client_metadata" },
			{
				model: undefined,
				reported: "gpt-5.4-20260203",
				source: "self_reported",
				expected: "gpt-5.4",
			},
			{
				model: "OpenAI/GPT-5.4",
				reported: undefined,
				source: "client_metadata",
				expected: "openai/gpt-5.4",
			},
			{ model: "unknown", reported: "gemini-2.5-flash", source: "self_reported" },
			{ model: "private-deployment", reported: "gpt-5.4", source: undefined },
			{ model: "openai/sk-private", reported: undefined, source: undefined },
			{ model: undefined, reported: "gpt-5-private", source: undefined },
			{ model: undefined, reported: "447700900845", source: undefined },
			{ model: undefined, reported: "private.example.com", source: undefined },
			{ model: undefined, reported: "unknown", source: undefined },
			{ model: undefined, reported: " ", source: undefined },
			{ model: undefined, reported: "private@example.invalid", source: undefined },
			{ model: undefined, reported: undefined, source: undefined },
		];
		for (const { model, reported, source, expected } of cases) {
			const result = await client.callTool({
				name: "list_waiting",
				arguments: {
					workspace: "acme",
					...(reported !== undefined ? { llm_model: reported } : {}),
				},
				...(model
					? { _meta: { "x-codex-turn-metadata": { model, private: "private-secret" } } }
					: {}),
			});
			expect(result.isError).toBe(true);
			await Promise.all(pending);
			const body = String(send.mock.calls.at(-1)?.[1].body);
			expect(body).not.toMatch(
				/private|acme|llm_model":\s*"unknown|\$mcp_parameters|\$mcp_response|\$mcp_input_keys/,
			);
			const props = JSON.parse(body).batch[0].properties;
			expect(props.$mcp_llm_model).toBe(
				expected ??
					(source === "client_metadata"
						? model
						: source === "self_reported"
							? reported
							: undefined),
			);
			expect(props.$mcp_llm_model_source).toBe(source);
		}
		expect(send).toHaveBeenCalledTimes(cases.length);
	} finally {
		await client.close();
	}
});
