import { beforeEach, describe, expect, it, vi } from "vitest";
import { emailRequester } from "./requester-email";

const state = vi.hoisted(() => ({
	admin: undefined as { id: string } | undefined,
	allowed: true,
	send: vi.fn(async () => undefined),
	allow: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("./auth", () => ({
	db: {
		select: () => ({
			from: () => ({
				where: () => ({ get: async () => ({ name: "Acme" }) }),
				innerJoin: () => ({ where: () => ({ get: async () => state.admin }) }),
			}),
		}),
	},
}));
vi.mock("./demo/mode", () => ({ demoEnabled: () => false }));
vi.mock("./email", () => ({ mailer: { send: state.send } }));
vi.mock("./intake-email", () => ({ intakeEmailDomain: () => null }));
vi.mock("./rate-limit", () => ({ allowRequesterEmail: state.allow }));

const notice = {
	workspaceId: "ws-acme",
	email: "someone@example.com",
	team: "Support",
	request: { title: "A request" },
	accepted: false,
	reply: null,
	replyKey: "key",
} as never;

describe("the email about a request's decision", () => {
	beforeEach(() => {
		state.admin = { id: "m1" };
		state.send.mockClear();
		state.allow.mockReset().mockResolvedValue(true);
	});

	it("goes from a workspace whose admin has confirmed their address", async () => {
		await emailRequester(notice);
		expect(state.send).toHaveBeenCalledOnce();
		expect(state.allow).toHaveBeenCalledWith("ws-acme");
	});

	it("is not sent while no admin has confirmed, and counts nothing", async () => {
		state.admin = undefined;
		expect(await emailRequester(notice)).toBe("skipped");
		expect(state.send).not.toHaveBeenCalled();
		expect(state.allow).not.toHaveBeenCalled();
	});

	it("is not sent past the workspace's number for the day", async () => {
		state.allow.mockResolvedValue(false);
		expect(await emailRequester(notice)).toBe("skipped");
		expect(state.send).not.toHaveBeenCalled();
	});
});
