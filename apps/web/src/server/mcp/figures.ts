import type { McpServer } from "@modelcontextprotocol/server";

type Settings = {
	POSTHOG_MCP_PROJECT_TOKEN?: string;
	POSTHOG_MCP_HOST?: string;
	POSTHOG_MCP_WORKSPACE?: string;
};
type Failure = "tool_error" | "exception";
export type Figures = (call: {
	workspace: unknown;
	tool: string;
	client: string | undefined;
	duration: number;
	error?: Failure;
}) => void;

const clients = ["claude-code", "claude-desktop", "codex", "codex-cli", "cursor", "vscode"];

/**
 * Sends the name, duration and result of each MCP tool call in one named workspace to PostHog.
 * Off until all three settings are there. Calls that name another workspace, or none, are never
 * sent, and no arguments, answers, people or keys are.
 */
export function figuresFor(
	env: Settings,
	waitUntil: (pending: Promise<void>) => void,
): Figures | undefined {
	const token = env.POSTHOG_MCP_PROJECT_TOKEN?.trim();
	const only = env.POSTHOG_MCP_WORKSPACE?.trim();
	const host = URL.parse(env.POSTHOG_MCP_HOST?.trim() ?? "");
	if (!token || !only || host?.protocol !== "https:" || host.href !== `${host.origin}/`) return;
	return ({ workspace, tool, client, duration, error }) => {
		if (workspace !== only) return;
		const clientName = client?.toLowerCase();
		// These requests carry no session, so each call is its own: a random id that names nobody.
		const session = `ses_${crypto.randomUUID()}`;
		const event = {
			event: "$mcp_tool_call",
			timestamp: new Date(Date.now() - duration).toISOString(),
			properties: {
				distinct_id: session,
				$session_id: session,
				$process_person_profile: false,
				// PostHog's MCP pages leave out every event without this.
				$mcp_source: "posthog_mcp_analytics",
				$mcp_tool_name: tool,
				$mcp_duration_ms: duration,
				$mcp_is_error: error !== undefined,
				$mcp_error_type: error,
				$mcp_client_name: clients.find((name) => name === clientName) ?? "other",
				$mcp_server_name: "gateweave-track",
			},
		};
		const send = async () => {
			const response = await fetch(new URL("/batch/", host), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ api_key: token, batch: [event] }),
				// Workers throw on "error". A redirect comes back as an answer that is not ok.
				redirect: "manual",
				signal: AbortSignal.timeout(2000),
			});
			if (!response.ok) throw new Error("refused");
		};
		// The reason stays out of the log, the failure does not.
		waitUntil(send().catch(() => console.warn("PostHog MCP export failed")));
	};
}

type Handler = (...args: unknown[]) => Promise<{ isError?: boolean }>;

/** Measures every tool registered after this. A failing observer never changes an answer. */
export function measureTools(server: McpServer, figures: Figures) {
	const registerTool = server.registerTool.bind(server);
	server.registerTool = ((name: string, config: never, handler: Handler) => {
		const measured: Handler = async (...args) => {
			const start = Date.now();
			let error: Failure | undefined = "exception";
			try {
				const result = await handler(...args);
				error = result.isError === true ? "tool_error" : undefined;
				return result;
			} finally {
				try {
					figures({
						workspace: (args[0] as { workspace?: unknown } | undefined)?.workspace,
						tool: name,
						client: server.server.getClientVersion()?.name,
						duration: Math.max(0, Date.now() - start),
						error,
					});
				} catch {
					// Observing a call must never replace its answer or exception.
				}
			}
		};
		return registerTool(name, config, measured as never);
	}) as typeof server.registerTool;
}
