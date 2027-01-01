import { beforeEach, describe, expect, it, vi } from "vitest";
import { addWebhook, sendTestDelivery } from "./webhooks";

const limit = vi.hoisted(() => vi.fn());

vi.mock("./auth", () => ({ appOrigin: vi.fn(), db: {}, getAuth: vi.fn() }));
vi.mock("./demo/mode", () => ({ demoEnabled: () => false }));
vi.mock("./email", () => ({ mailer: { send: vi.fn() } }));
vi.mock("./rate-limit", () => ({ limitWebhookTests: limit }));
vi.mock("./workspaces", () => ({ findMembership: vi.fn(), workspaceStub: vi.fn() }));

const stub = { createWebhook: vi.fn(), testWebhook: vi.fn() };
const access = (over: { admin?: boolean; verified?: boolean } = {}) =>
	({ admin: true, verified: true, link: { id: "ws-acme" }, member: {}, stub, ...over }) as never;

describe("webhooks", () => {
	beforeEach(() => {
		stub.createWebhook.mockReset();
		stub.testWebhook.mockReset();
		limit.mockReset().mockResolvedValue({ allowed: true, retryAfter: null });
	});

	it("are added once the admin has confirmed their address", async () => {
		expect(await addWebhook(access({ verified: false }), {} as never)).toMatchObject({ ok: false });
		expect(stub.createWebhook).not.toHaveBeenCalled();
		await addWebhook(access(), {} as never);
		expect(stub.createWebhook).toHaveBeenCalledOnce();
	});

	it("are tested as often as the workspace's number allows", async () => {
		await sendTestDelivery(access(), "hook");
		expect(limit).toHaveBeenCalledWith("ws-acme");
		expect(stub.testWebhook).toHaveBeenCalledOnce();

		limit.mockResolvedValue({ allowed: false, retryAfter: 120 });
		expect(await sendTestDelivery(access(), "hook")).toMatchObject({
			ok: false,
			message: expect.stringContaining("Try again in 2 minutes"),
		});
		expect(stub.testWebhook).toHaveBeenCalledOnce();
	});

	it("count nothing for a member, whom the workspace refuses itself", async () => {
		await sendTestDelivery(access({ admin: false }), "hook");
		expect(limit).not.toHaveBeenCalled();
	});
});
