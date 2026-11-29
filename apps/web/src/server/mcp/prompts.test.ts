import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { createTrackServer } from "./tools";

async function promptsClient() {
	const handler = createMcpHandler(() =>
		createTrackServer({
			origin: "https://track.example.com",
			workspaces: async () => [],
			workspace: async () => null,
		}),
	);
	const client = new Client({ name: "mcp-prompts-test", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL("https://track.example.com/mcp"), {
			fetch: (url, init) => handler.fetch(new Request(url, init)),
		}),
	);
	return client;
}

describe("MCP prompts", () => {
	it("lists the ready starting points", async () => {
		const client = await promptsClient();
		try {
			const prompts = (await client.listPrompts()).prompts.map((prompt) => prompt.name).sort();
			expect(prompts).toEqual(["plan_issue", "triage_inbox", "what_changed_this_week"]);
		} finally {
			await client.close();
		}
	});

	it("returns instructions that use existing tools and ask for missing context", async () => {
		const client = await promptsClient();
		try {
			const result = await client.getPrompt({
				name: "plan_issue",
				arguments: { workspace: "acme", issue: "ENG-12" },
			});
			const text =
				result.messages[0]?.content.type === "text" ? result.messages[0].content.text : "";
			expect(text).toContain("ENG-12");
			expect(text).toContain("get_issue");
			expect(text).toContain("ask before planning");
		} finally {
			await client.close();
		}
	});
});
