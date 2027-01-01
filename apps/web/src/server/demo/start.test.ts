import { describe, expect, it, vi } from "vitest";
import { DemoError, startDemoSandbox } from "./start";

const limits = vi.hoisted(() => ({ one: vi.fn(), all: vi.fn() }));

vi.mock("cloudflare:workers", () => ({ env: { TRACK_DEMO: "1" } }));
vi.mock("../auth", () => ({
	db: {},
	getAuth: () => {
		throw new Error("nothing is made past a limit");
	},
}));
vi.mock("../auth/agents", () => ({
	AGENT_EMAIL_DOMAIN: "agents.invalid",
	AGENT_ROLE: "agent",
	deleteOrphanedAgents: vi.fn(),
}));
vi.mock("../workspaces", () => ({
	destroyWorkspace: vi.fn(),
	findWorkspaceStub: vi.fn(),
	syncMembership: vi.fn(),
}));
vi.mock("../rate-limit", () => ({ limitDemoStarts: limits.one, limitAllDemoStarts: limits.all }));

const headers = new Headers({ "cf-connecting-ip": "203.0.113.1" });

describe("the demo as a whole", () => {
	it("opens no more past its number and says how long to wait", async () => {
		limits.one.mockResolvedValue({ allowed: true, retryAfter: null });
		limits.all.mockResolvedValue({ allowed: false, retryAfter: 300 });
		const refused = startDemoSandbox(headers);
		await expect(refused).rejects.toThrow(DemoError);
		await expect(refused).rejects.toThrow("Try again in 5 minutes");
	});

	it("counts nothing for a visitor over their own number", async () => {
		limits.all.mockClear();
		limits.one.mockResolvedValue({ allowed: false, retryAfter: 300 });
		await expect(startDemoSandbox(headers)).rejects.toThrow(DemoError);
		expect(limits.all).not.toHaveBeenCalled();
	});
});
