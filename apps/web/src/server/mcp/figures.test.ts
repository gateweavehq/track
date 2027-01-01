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

async function connect(figures?: Figures) {
	const handler = createMcpHandler(() => createTrackServer(access, { figures }));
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
