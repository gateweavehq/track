import { SOURCE_THRESHOLDS } from "@gateweave/track-protocol";
import { expect, it, vi } from "vitest";
import { addWorkspaceMachineClient } from "./agents";
import { approveAgentConnection, approveSourceConnection, getConnectOffer } from "./connect";
import { rotateGitHubSecret } from "./github";
import { previewInvitation } from "./members";
import { getNotificationSettings } from "./notifications";
import { getSourceSettings } from "./sources";
import { deleteWebhook, getWorkspaceWebhooks, rotateWebhookSecret, testWebhook } from "./webhooks";
import { getWorkspace } from "./workspace";

// Capture the actual Standard Schema passed to Start without executing any handler.
vi.mock("@tanstack/react-start", () => ({
	createServerFn: () => ({ validator: (schema: unknown) => ({ handler: () => schema }) }),
	createIsomorphicFn: () => ({ server: () => ({ client: () => null }) }),
}));
vi.mock("@tanstack/react-start/server", () => ({}));
async function read(endpoint: unknown, input: unknown) {
	if (typeof endpoint === "function") {
		try {
			return endpoint(input);
		} catch (error) {
			if (error instanceof Error && error.message.startsWith("[")) return "refused";
			throw error;
		}
	}
	type Result = { value?: unknown; issues?: unknown[] };
	const schema = endpoint as {
		"~standard": { validate: (input: unknown) => Result | Promise<Result> };
	};
	const result = await schema["~standard"].validate(input);
	return result.issues ? "refused" : result.value;
}
it("keeps workspace, invitation and identifier boundaries", async () => {
	for (const handler of [
		getWorkspace,
		getWorkspaceWebhooks,
		getNotificationSettings,
		getSourceSettings,
	]) {
		expect(await read(handler, "")).toBe("refused");
		expect(await read(handler, " ")).toBe(" ");
		expect(await read(handler, "😀")).toBe("😀");
		expect(await read(handler, [])).toBe("refused");
	}
	expect(await read(previewInvitation, "😀".repeat(128))).toBe("😀".repeat(128));
	expect(await read(previewInvitation, "😀".repeat(129))).toBe("refused");
	for (const handler of [rotateGitHubSecret, deleteWebhook, rotateWebhookSecret, testWebhook]) {
		const value = { workspace: "one", id: "😀".repeat(64) };
		expect(await read(handler, { ...value, extra: true })).toStrictEqual(value);
		expect(await read(handler, { ...value, id: value.id + "x" })).toBe("refused");
	}
});
it("trims a machine client id before testing its length", async () => {
	const organizationId = "org",
		clientId = "😀".repeat(100);
	expect(
		await read(addWorkspaceMachineClient, { organizationId, clientId: " " + clientId + " " }),
	).toStrictEqual({ organizationId, clientId });
	expect(await read(addWorkspaceMachineClient, { organizationId, clientId: " " })).toBe("refused");
});
it("distinguishes a nullable team from a missing one and accepts only known thresholds", async () => {
	const common = { query: "", workspace: "one", decision: "allow" };
	const query = "😀".repeat(8192);
	expect(await read(getConnectOffer, query)).toBe(query);
	expect(await read(getConnectOffer, query + "😀")).toBe("refused");
	const agent = { ...common, workspace: "😀".repeat(64), teamId: null, name: "😀".repeat(200) };
	for (const key of ["workspace", "name"] as const)
		expect(await read(approveAgentConnection, { ...agent, [key]: agent[key] + "😀" })).toBe(
			"refused",
		);
	expect(await read(approveAgentConnection, agent)).toStrictEqual(agent);
	expect(await read(approveAgentConnection, { ...agent, teamId: undefined })).toBe("refused");
	const source = {
		...common,
		teamId: "",
		lowestSeverity: SOURCE_THRESHOLDS[0],
		closeWhenCleared: false,
		assigneeId: null,
	};
	expect(await read(approveSourceConnection, source)).toStrictEqual(source);
	expect(await read(approveSourceConnection, { ...source, lowestSeverity: "bogus" })).toBe(
		"refused",
	);
});
