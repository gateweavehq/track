import type { PushNotice } from "@gateweave/track-sync-server";
import { beforeEach, expect, it, vi } from "vitest";
import { pushInboxNews } from "./index";

const { sendWebPush, devices } = vi.hoisted(() => ({
	sendWebPush: vi.fn(),
	devices: [
		{ endpoint: "https://push.test/1", p256dh: "p", auth: "a", slug: "acme" },
		{ endpoint: "https://push.test/2", p256dh: "p", auth: "a", slug: "acme" },
	],
}));
vi.mock("cloudflare:workers", () => ({ env: { PUSH_VAPID_KEY: "set" } }));
vi.mock("./webpush", () => ({ sendWebPush, readVapidKey: async () => ({ publicKey: "k" }) }));
vi.mock("../auth", () => {
	const query = {
		from: () => query,
		innerJoin: () => query,
		where: () => query,
		all: async () => devices,
	};
	return {
		db: { select: () => query, delete: () => ({ where: () => ({ run: async () => {} }) }) },
		getAuth: vi.fn(),
	};
});

const notice = {
	workspace: { id: "ws-1", slug: "acme", origin: "https://track.test" },
	member: { id: "u-1" },
	items: [
		{
			issue: { key: "ENG-1", title: "Export" },
			event: { type: "comment", commentId: "c-1" },
			actor: "Ann",
			actorIsAgent: false,
			unread: 1,
			updatedAt: 0,
			comment: "Hi",
			statusName: null,
		},
	],
} as unknown as PushNotice;

beforeEach(() => {
	sendWebPush.mockReset();
	vi.spyOn(console, "error").mockImplementation(() => {});
});

it("throws when no device took the news", async () => {
	sendWebPush.mockResolvedValue("failed");
	await expect(pushInboxNews(notice)).rejects.toThrow("no device");
});

it("does not throw when one device took it, or when every service refused the subscription", async () => {
	sendWebPush.mockResolvedValueOnce("sent").mockResolvedValue("failed");
	await expect(pushInboxNews(notice)).resolves.toBeUndefined();
	sendWebPush.mockReset();
	sendWebPush.mockResolvedValue("refused");
	await expect(pushInboxNews(notice)).resolves.toBe("skipped");
});
