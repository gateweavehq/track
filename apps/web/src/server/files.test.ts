import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleFileRequest } from "./files";
import { handleIntakeEmail } from "./intake-email";

// A file that is still arriving while its workspace is deleted lands after the deletion has listed
// the files. Only a bucket that takes the workspace away in the middle of a write can show that, so
// everything the two gateways reach is a stand-in.

const { DOMAIN, WORKSPACE, KEY, state, files, bucket, release, uploads } = vi.hoisted(() => {
	const state = { deleted: false, deleteDuringPut: false };
	const files = new Map<string, true>();
	return {
		DOMAIN: "requests.track.test",
		WORKSPACE: "ws8xyz",
		KEY: "aaaabbbbccccdddd",
		state,
		files,
		bucket: {
			head: async (key: string) => (files.has(key) ? {} : null),
			put: async (key: string) => {
				// The deletion lists the files while this one is still arriving.
				if (state.deleteDuringPut) state.deleted = true;
				files.set(key, true);
				return {};
			},
			delete: async (key: string) => {
				files.delete(key);
			},
		},
		release: vi.fn(),
		uploads: vi.fn(async () => ({ allowed: true, retryAfter: null as number | null })),
	};
});

vi.mock("cloudflare:workers", () => ({ env: { INTAKE_EMAIL_DOMAIN: DOMAIN, FILES: bucket } }));
vi.mock("./auth", () => ({
	db: {
		select: () => ({
			from: () => ({
				where: () => ({ get: async () => (state.deleted ? undefined : { id: WORKSPACE }) }),
			}),
		}),
	},
	getAuth: () => ({ api: { getSession: async () => ({ user: { id: "maya" } }) } }),
}));
vi.mock("./auth/agents", () => ({ hasAgentKey: vi.fn() }));
vi.mock("./auth/config", () => ({ MCP_SCOPE: "mcp" }));
vi.mock("./auth/grants", () => ({ hasConsent: vi.fn() }));
vi.mock("./demo/mode", () => ({ demoEnabled: () => false }));
vi.mock("./file-quota", () => ({
	releaseFileStorage: release,
	reserveFileStorage: async () => true,
}));
vi.mock("./rate-limit", () => ({
	limitEmailedReplies: async () => true,
	limitEmailedRequests: async () => true,
	limitUploads: uploads,
}));
vi.mock("./workspaces", () => ({
	findMembershipById: async () => ({ workspaceId: WORKSPACE }),
	findWorkspaceStub: async () => ({
		intakeEmail: async () => true,
		intakeDelivered: async () => false,
		lastSortOrder: async () => null,
		fileRequest: async () => !state.deleted,
	}),
}));

const OLDER = `${WORKSPACE}/older/notes.txt`;

function upload() {
	return handleFileRequest(
		new Request(`https://track.test/api/files/${WORKSPACE}/${crypto.randomUUID()}/a.txt`, {
			method: "PUT",
			headers: { origin: "https://track.test", "content-length": "5" },
			body: "hello",
		}),
	);
}

async function mail() {
	const raw = [
		"From: sam@customer.test",
		`To: ${WORKSPACE}.${KEY}@${DOMAIN}`,
		"Subject: Two files",
		'Content-Type: multipart/mixed; boundary="b"',
		"",
		...["one.txt", "two.txt"].flatMap((name) => [
			"--b",
			"Content-Type: text/plain",
			`Content-Disposition: attachment; filename="${name}"`,
			"",
			"hello",
		]),
		"--b--",
		"",
	].join("\r\n");
	await handleIntakeEmail({
		from: "sam@customer.test",
		to: `${WORKSPACE}.${KEY}@${DOMAIN}`,
		raw: new Response(raw).body,
		rawSize: raw.length,
		headers: new Headers(),
		setReject: () => {},
	} as unknown as ForwardableEmailMessage);
}

beforeEach(() => {
	state.deleted = false;
	state.deleteDuringPut = false;
	files.clear();
	files.set(OLDER, true);
});

afterEach(() => {
	vi.clearAllMocks();
});

describe("a file that arrives while its workspace is deleted", () => {
	it("is kept while the workspace is there", async () => {
		expect((await upload()).status).toBe(201);
		await mail();
		expect(files.size).toBe(4);
	});

	it("is removed again after an upload", async () => {
		state.deleteDuringPut = true;
		expect((await upload()).status).toBe(404);
		expect([...files.keys()]).toEqual([OLDER]);
		// Giving the space back would reach the deleted workspace's object, and make it again.
		expect(release).not.toHaveBeenCalled();
	});

	it("is removed again after an email, which stores no more of them", async () => {
		state.deleteDuringPut = true;
		const put = vi.spyOn(bucket, "put");
		await mail();
		expect([...files.keys()]).toEqual([OLDER]);
		expect(put).toHaveBeenCalledTimes(1);
		expect(release).not.toHaveBeenCalled();
	});
});

describe("the uploads a person has in a day", () => {
	it("refuses a file past them, says how long to wait and stores nothing", async () => {
		uploads.mockResolvedValueOnce({ allowed: false, retryAfter: 600 });
		const stored = files.size;

		const response = await upload();

		expect(response.status).toBe(429);
		expect(response.headers.get("Retry-After")).toBe("600");
		expect(await response.text()).toContain("Try again in 10 minutes");
		expect(files.size).toBe(stored);
		expect(uploads).toHaveBeenLastCalledWith("maya", 5);
	});
});
