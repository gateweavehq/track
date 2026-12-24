import { expect } from "@playwright/test";

/** Calls one MCP tool as an agent, over plain HTTP like any MCP client would, and returns its data. */
export async function callTool(
	origin: string,
	key: string,
	name: string,
	args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const url = `${origin}/mcp`;
	const headers: Record<string, string> = {
		authorization: `Bearer ${key}`,
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
	};
	// Responses are JSON or a server-sent event stream with one `data:` line per message.
	async function rpc(body: Record<string, unknown>): Promise<unknown> {
		const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
		const text = await response.text();
		expect(response.status, text).toBeLessThan(300);
		const session = response.headers.get("mcp-session-id");
		if (session) headers["mcp-session-id"] = session;
		const data = text
			.split("\n")
			.filter((line) => line.startsWith("data:"))
			.map((line) => line.slice(5).trim());
		return JSON.parse(data[data.length - 1] ?? (text || "null"));
	}

	await rpc({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "e2e", version: "1.0.0" },
		},
	});
	await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
	const result = (await rpc({
		jsonrpc: "2.0",
		id: 2,
		method: "tools/call",
		params: { name, arguments: args },
	})) as { result?: { isError?: boolean; structuredContent?: Record<string, unknown> } };
	expect(result.result?.isError ?? false, JSON.stringify(result)).toBe(false);
	return result.result?.structuredContent ?? {};
}
