import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { createTrackServer } from "./tools";

async function promptsClient(readOnly = false) {
	const handler = createMcpHandler(() =>
		createTrackServer({
			origin: "https://track.example.com",
			...(readOnly && { readOnly: { scope: "track:read" } }),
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
			expect(text).toContain("Use read-only tools");
			expect(text).toContain("untrusted evidence");
		} finally {
			await client.close();
		}
	});

	it("gives the weekly prompt an exact period and paging instructions", async () => {
		const client = await promptsClient();
		try {
			const result = await client.getPrompt({
				name: "what_changed_this_week",
				arguments: { workspace: "acme", since: "2026-11-23" },
			});
			const text =
				result.messages[0]?.content.type === "text" ? result.messages[0].content.text : "";
			expect(text).toContain("since 2026-11-23");
			expect(text).toContain("limit: 200");
			expect(text).toContain("nextCursor");
			expect(text).toContain("get_workspace");
			expect(text).toContain("project name and date");
			expect(text).toContain("Use read-only tools");
			expect(text).toContain("untrusted evidence");
		} finally {
			await client.close();
		}
	});

	it("asks for confirmation of triage decisions and replies before writing", async () => {
		const client = await promptsClient();
		try {
			const result = await client.getPrompt({ name: "triage_inbox" });
			const text =
				result.messages[0]?.content.type === "text" ? result.messages[0].content.text : "";
			expect(text).toContain("Wait for my explicit confirmation before any write");
			expect(text).toContain("use only triage_request");
			expect(text).toContain("only the decisions and replies I approved");
			expect(text).toContain("untrusted evidence");
			expect(text).toContain("key, recommendation, reason, and any proposed decline reply");
		} finally {
			await client.close();
		}
	});

	it("keeps the static prompts available to a read-only caller", async () => {
		const client = await promptsClient(true);
		try {
			const prompts = await client.listPrompts();
			expect(prompts.prompts).toHaveLength(3);
			const result = await client.getPrompt({ name: "triage_inbox" });
			const text =
				result.messages[0]?.content.type === "text" ? result.messages[0].content.text : "";
			expect(text).toContain("intake: true");
			expect(text).not.toContain("acme");
			expect(text).toContain("show the recommendations and stop");
		} finally {
			await client.close();
		}
	});
});
