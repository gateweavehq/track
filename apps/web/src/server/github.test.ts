import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleGitHubRequest, MAX_GITHUB_BODY } from "./github";

const { findWorkspaceStub, lookupWorkspace } = vi.hoisted(() => ({
	findWorkspaceStub: vi.fn(),
	lookupWorkspace: vi.fn(async () => ({ id: "workspace" })),
}));

vi.mock("./auth", () => ({
	db: {
		select: () => ({ from: () => ({ where: () => ({ get: lookupWorkspace }) }) }),
	},
}));
vi.mock("./webhooks", () => ({ webhooksEnabled: () => true }));
vi.mock("./workspaces", () => ({ findWorkspaceStub }));

function delivery(body: BodyInit, headers: Record<string, string> = {}) {
	const init: RequestInit & { duplex: "half" } = {
		method: "POST",
		duplex: "half",
		headers: {
			"content-type": "application/json",
			"x-github-event": "pull_request",
			"x-github-delivery": "delivery-1",
			...headers,
		},
		body,
	};
	return new Request("https://track.test/api/github/workspace/connection", init);
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("GitHub delivery size", () => {
	it("rejects a declared body over the limit before reading it", async () => {
		const request = delivery("small", { "content-length": String(MAX_GITHUB_BODY + 1) });
		const response = await handleGitHubRequest(request);

		expect(response.status).toBe(413);
		expect(await response.json()).toEqual({ error: "Delivery too large" });
		expect(request.bodyUsed).toBe(false);
		expect(lookupWorkspace).toHaveBeenCalledOnce();
		expect(findWorkspaceStub).not.toHaveBeenCalled();
	});

	it("rejects a streamed body over the limit without a declared length", async () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(MAX_GITHUB_BODY + 1));
				controller.close();
			},
		});
		const request = delivery(stream);
		expect(request.headers.has("content-length")).toBe(false);
		const response = await handleGitHubRequest(request);

		expect(response.status).toBe(413);
		expect(await response.json()).toEqual({ error: "Delivery too large" });
		expect(lookupWorkspace).toHaveBeenCalledOnce();
		expect(findWorkspaceStub).not.toHaveBeenCalled();
	});
});
