import { join } from "node:path";
import type { Snapshot } from "@gateweave/track-protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { unstable_readConfig } from "wrangler";
import turnstileTestKeys from "../src/lib/turnstile-test-keys.json";
import { solveTurnstileOn, startTrack, TURNSTILE_PASS, TURNSTILE_SITE_KEY } from "./track-worker";

// A team's public request form (TRK-41) in the built Worker: a page of its own, without a
// session, that files requests into the team's intake once Turnstile has passed the person.

const origin = "https://track.test";
const cloudEnvironment = unstable_readConfig(
	{ config: join(import.meta.dirname, "../../../wrangler.jsonc"), env: "cloud" },
	{ hideWarnings: true },
).vars.GATEWEAVE_ENVIRONMENT;
if (cloudEnvironment !== "cloud") throw new Error("The cloud fixture needs production mode");
const cloudMode = { GATEWEAVE_ENVIRONMENT: cloudEnvironment };

let track: Awaited<ReturnType<typeof startTrack>>;
let workspaceId: string;
type Owner = { id: string; name: string; email: string; image: null; role: string };
let owner: Owner;

async function setUpTrack(
	vars: Record<string, string> = {},
	outbound?: (request: Request, url: URL) => Promise<Response | undefined>,
) {
	const instance = await startTrack(origin, { vars, outbound });
	const signUp = await instance.fetch(`${origin}/api/auth/sign-up/email`, {
		method: "POST",
		headers: { origin, "cf-connecting-ip": "203.0.113.90", "content-type": "application/json" },
		body: JSON.stringify({ name: "Ines", email: "ines@track.test", password: "a-long-password" }),
	});
	const { user } = (await signUp.json()) as { user: { id: string } };
	// A requester is emailed only from a workspace whose admin has confirmed their address.
	await instance.db.prepare("UPDATE user SET email_verified = 1 WHERE id = ?").bind(user.id).run();
	const cookie = signUp.headers
		.getSetCookie()
		.map((each) => each.split(";")[0])
		.join("; ");
	const created = await instance.fetch(`${origin}/api/auth/organization/create`, {
		method: "POST",
		headers: { origin, cookie, "content-type": "application/json" },
		body: JSON.stringify({ name: "Acme", slug: "acme" }),
	});
	const workspace = ((await created.json()) as { id: string }).id;
	const userOwner = {
		id: user.id,
		name: "Ines",
		email: "ines@track.test",
		image: null,
		role: "owner",
	};
	await instance.mutate(workspace, userOwner, {
		name: "team.create",
		args: { id: "team-eng", key: "ENG", name: "Engineering" },
	});
	return { instance, workspace, owner: userOwner };
}

beforeAll(async () => {
	const started = await setUpTrack();
	track = started.instance;
	workspaceId = started.workspace;
	owner = started.owner;
});

afterAll(async () => {
	await track?.dispose();
});

async function snapshot() {
	return track.rpc<Snapshot>(workspaceId, "snapshot", owner);
}

async function turnOnFor(
	instance: Awaited<ReturnType<typeof startTrack>>,
	workspace: string,
	user: Owner,
): Promise<string> {
	await instance.mutate(workspace, user, {
		name: "team.update",
		args: { id: "team-eng", patch: { intakeForm: true } },
	});
	const keys = await instance.rpc<{ ok: true; value: { formKey: string | null } }>(
		workspace,
		"teamIntakeKeys",
		user,
		"team-eng",
	);
	const key = keys.value.formKey;
	if (!key) throw new Error("The form did not turn on");
	return key;
}

function turnOn(): Promise<string> {
	return turnOnFor(track, workspaceId, owner);
}

function submitTo(
	instance: Awaited<ReturnType<typeof startTrack>>,
	workspace: string,
	key: string,
	fields: Record<string, string>,
	address = "198.51.100.7",
) {
	return instance.fetch(`${origin}/request/${workspace}/${key}`, {
		method: "POST",
		headers: {
			"cf-connecting-ip": address,
			"content-type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams(fields).toString(),
	});
}

function submit(key: string, fields: Record<string, string>, address = "198.51.100.7") {
	return submitTo(track, workspaceId, key, fields, address);
}

describe("request form", () => {
	it("shows a form with Turnstile while the team has it on, and nothing otherwise", async () => {
		const missing = await track.fetch(`${origin}/request/${workspaceId}/${"0".repeat(32)}`);
		expect(missing.status).toBe(404);
		await missing.text();

		const key = await turnOn();
		const page = await track.fetch(`${origin}/request/${workspaceId}/${key}`);
		expect(page.status).toBe(200);
		expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
		expect(page.headers.get("permissions-policy")).toBe(
			"camera=(), microphone=(), geolocation=(), payment=(), usb=()",
		);
		const html = await page.text();
		expect(html).toContain("Engineering at Acme");
		expect(html).toContain(`data-sitekey="${TURNSTILE_SITE_KEY}"`);

		const elsewhere = await track.fetch(`${origin}/request/not-a-workspace/${key}`);
		expect(elsewhere.status).toBe(404);
		await elsewhere.text();
	});

	it("files a request into the team's intake once Turnstile passes the person", async () => {
		const key = await turnOn();
		const refused = await submit(key, {
			title: "Export to PDF",
			description: "",
			email: "",
			"cf-turnstile-response": "fail",
		});
		expect(refused.status).toBe(403);
		// The form comes back with what they typed.
		expect(await refused.text()).toContain('value="Export to PDF"');

		const invalid = await submit(key, {
			title: " ",
			"cf-turnstile-response": TURNSTILE_PASS,
		});
		expect(invalid.status).toBe(400);
		await invalid.text();

		const sent = await submit(key, {
			title: "Export to PDF",
			description: "For the <b>board</b>.",
			email: "sam@customer.test",
			"cf-turnstile-response": TURNSTILE_PASS,
		});
		expect(sent.status).toBe(201);
		expect(await sent.text()).toContain("Request sent");

		const filed = (await snapshot()).issues.filter((issue) => issue.title === "Export to PDF");
		expect(filed).toEqual([
			expect.objectContaining({
				teamId: "team-eng",
				intake: true,
				creatorId: "form",
				description:
					"For the <b>board</b>.\n\nSent through the request form by <sam@customer.test>.",
			}),
		]);
	});

	// TRK-79: Track refuses NUL characters, which pasted text can carry unseen.
	it("files pasted text with the NUL characters taken out, rather than refusing it", async () => {
		const key = await turnOn();
		const sent = await submit(
			key,
			{
				title: "Import\0 from CSV 🧪",
				description: "Paste\0d from a PDF: 漢字",
				"cf-turnstile-response": TURNSTILE_PASS,
			},
			"198.51.100.79",
		);
		expect(sent.status).toBe(201);
		await sent.text();
		const filed = (await snapshot()).issues.filter((issue) => issue.title.startsWith("Import"));
		expect(filed).toEqual([
			expect.objectContaining({
				title: "Import from CSV 🧪",
				description: "Pasted from a PDF: 漢字",
			}),
		]);
	});

	it("refuses a token solved on another host, as a page elsewhere with the same widget would", async () => {
		const key = await turnOn();
		solveTurnstileOn("elsewhere.test");
		try {
			const response = await submit(key, {
				title: "From elsewhere",
				"cf-turnstile-response": TURNSTILE_PASS,
			});
			expect(response.status).toBe(403);
			await response.text();
		} finally {
			solveTurnstileOn("track.test");
		}
		expect((await snapshot()).issues.some((issue) => issue.title === "From elsewhere")).toBe(false);
	});

	it("keeps hostname checking with a synthetic real key and the obsolete test-mode flag", async () => {
		const production = await setUpTrack({
			...cloudMode,
			TURNSTILE_TEST_MODE: "1",
			TURNSTILE_SITE_KEY: "fake-non-test-site-key",
			TURNSTILE_SECRET_KEY: "turnstile-test-secret",
		});
		try {
			const key = await turnOnFor(production.instance, production.workspace, production.owner);
			solveTurnstileOn("track.test");
			const accepted = await submitTo(production.instance, production.workspace, key, {
				title: "Correct hostname",
				"cf-turnstile-response": TURNSTILE_PASS,
			});
			expect(accepted.status).toBe(201);
			await accepted.text();

			solveTurnstileOn("elsewhere.test");
			try {
				const response = await submitTo(production.instance, production.workspace, key, {
					title: "Wrong host despite old flag",
					"cf-turnstile-response": TURNSTILE_PASS,
				});
				expect(response.status).toBe(403);
				await response.text();
			} finally {
				solveTurnstileOn("track.test");
			}
			const snapshot = await production.instance.rpc<Snapshot>(
				production.workspace,
				"snapshot",
				production.owner,
			);
			expect(snapshot.issues.some((issue) => issue.title === "Correct hostname")).toBe(true);
			expect(snapshot.issues.some((issue) => issue.title === "Wrong host despite old flag")).toBe(
				false,
			);
		} finally {
			await production.instance.dispose();
		}
	});

	it("accepts the always-pass test pair locally without weakening real-key host checks", async () => {
		const local = await setUpTrack({
			TURNSTILE_SITE_KEY: turnstileTestKeys.alwaysPass.siteKey,
			TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysPass.secretKey,
			GATEWEAVE_ENVIRONMENT: "local",
		});
		try {
			const key = await turnOnFor(local.instance, local.workspace, local.owner);
			const response = await submitTo(local.instance, local.workspace, key, {
				title: "Local test key",
				"cf-turnstile-response": "browser-test-token",
			});
			expect(response.status).toBe(201);
			await response.text();
		} finally {
			await local.instance.dispose();
		}
	});

	// An unset mode is production: a deployment that never named its environment fails closed
	// rather than let the always-pass pair through.
	it.each([
		["unset", {}],
		["an unknown", { GATEWEAVE_ENVIRONMENT: "cluod" }],
	])(
		"treats %s mode as production and refuses to answer on the always-pass pair",
		async (_name, mode) => {
			const production = await startTrack(origin, {
				vars: {
					...mode,
					TURNSTILE_SITE_KEY: turnstileTestKeys.alwaysPass.siteKey,
					TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysPass.secretKey,
				},
			});
			try {
				const response = await production.fetch(`${origin}/login`);
				expect(response.status).toBeGreaterThanOrEqual(500);
				await response.text();
			} finally {
				await production.dispose();
			}
		},
	);

	it("returns 404 for an enabled team form while the server has no Turnstile keys", async () => {
		const withoutKeys = await setUpTrack({ TURNSTILE_SITE_KEY: "", TURNSTILE_SECRET_KEY: "" });
		try {
			const key = await turnOnFor(withoutKeys.instance, withoutKeys.workspace, withoutKeys.owner);
			const response = await withoutKeys.instance.fetch(
				`${origin}/request/${withoutKeys.workspace}/${key}`,
			);
			expect(response.status).toBe(404);
			await response.text();
		} finally {
			await withoutKeys.instance.dispose();
		}
	});

	it.each([
		["always-fail", turnstileTestKeys.alwaysFail.siteKey, turnstileTestKeys.alwaysFail.secretKey],
		[
			"timeout-or-duplicate",
			turnstileTestKeys.alwaysPass.siteKey,
			turnstileTestKeys.timeoutOrDuplicate.secretKey,
		],
	])("refuses Cloudflare's %s test pair and files nothing", async (_name, siteKey, secretKey) => {
		const local = await setUpTrack({
			TURNSTILE_SITE_KEY: siteKey,
			TURNSTILE_SECRET_KEY: secretKey,
			GATEWEAVE_ENVIRONMENT: "local",
		});
		try {
			const key = await turnOnFor(local.instance, local.workspace, local.owner);
			const response = await submitTo(local.instance, local.workspace, key, {
				title: `Refused ${secretKey.slice(0, 1)}`,
				"cf-turnstile-response": "browser-test-token",
			});
			expect(response.status).toBe(403);
			await response.text();
			const snapshot = await local.instance.rpc<Snapshot>(local.workspace, "snapshot", local.owner);
			expect(
				snapshot.issues.some((issue) => "creatorId" in issue && issue.creatorId === "form"),
			).toBe(false);
		} finally {
			await local.instance.dispose();
		}
	});

	it.each([
		["always-pass secret", { TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysPass.secretKey }],
		["always-fail secret", { TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysFail.secretKey }],
		[
			"timeout-or-duplicate secret",
			{ TURNSTILE_SECRET_KEY: turnstileTestKeys.timeoutOrDuplicate.secretKey },
		],
		["interactive site", { TURNSTILE_SITE_KEY: turnstileTestKeys.interactive.siteKey }],
		[
			"invisible always-pass site",
			{ TURNSTILE_SITE_KEY: turnstileTestKeys.invisibleAlwaysPass.siteKey },
		],
		[
			"invisible always-fail site",
			{ TURNSTILE_SITE_KEY: turnstileTestKeys.invisibleAlwaysFail.siteKey },
		],
		[
			"invisible always-pass site key as secret",
			{ TURNSTILE_SECRET_KEY: turnstileTestKeys.invisibleAlwaysPass.siteKey },
		],
	])("refuses to answer in production on published Turnstile %s test key", async (_name, vars) => {
		const production = await startTrack(origin, {
			vars: { ...cloudMode, ...vars },
		});
		try {
			const response = await production.fetch(`${origin}/login`);
			expect(response.status).toBeGreaterThanOrEqual(500);
			await response.text();
		} finally {
			await production.dispose();
		}
	});

	it("still answers in production with correctly configured real keys", async () => {
		const production = await startTrack(origin, {
			vars: {
				...cloudMode,
				TURNSTILE_SITE_KEY: "real-production-site-key",
				TURNSTILE_SECRET_KEY: "turnstile-test-secret",
			},
		});
		try {
			const response = await production.fetch(`${origin}/login`);
			expect(response.status).toBe(200);
			await response.text();
		} finally {
			await production.dispose();
		}
	});

	it("answers locally on the always-pass pair when the mode is explicitly local", async () => {
		const local = await startTrack(origin, {
			vars: {
				GATEWEAVE_ENVIRONMENT: "local",
				TURNSTILE_SITE_KEY: turnstileTestKeys.alwaysPass.siteKey,
				TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysPass.secretKey,
			},
		});
		try {
			const response = await local.fetch(`${origin}/login`);
			expect(response.status).toBe(200);
			await response.text();
		} finally {
			await local.dispose();
		}
	});

	it("emails the person who left an address what the team decided", async () => {
		const key = await turnOn();
		const sent = await submit(key, {
			title: "Offline mode",
			email: "kim@customer.test",
			"cf-turnstile-response": TURNSTILE_PASS,
		});
		expect(sent.status).toBe(201);
		await sent.text();
		const request = (await snapshot()).issues.find((issue) => issue.title === "Offline mode");
		if (!request) throw new Error("Not filed");
		await track.mutate(workspaceId, owner, {
			name: "issue.decline",
			args: {
				id: request.id,
				reply: { id: crypto.randomUUID(), body: "It already works offline." },
			},
		});
		await vi.waitFor(async () => {
			const emails = (await track.emails()).filter((email) => email.to === "kim@customer.test");
			expect(emails).toEqual([
				expect.objectContaining({
					subject: "Your request was declined: Offline mode",
					text: expect.stringContaining("> It already works offline."),
				}),
			]);
		});
	});

	it("says the form cannot be sent when Turnstile cannot check, and counts no request", async () => {
		let answer: (() => Promise<Response>) | undefined;
		const broken = await setUpTrack({}, async (_request, url) =>
			url.host === "challenges.cloudflare.com" ? answer?.() : undefined,
		);
		try {
			const { instance, workspace } = broken;
			const key = await turnOnFor(instance, workspace, broken.owner);
			const send = () =>
				submitTo(instance, workspace, key, {
					title: "Sent during the fault",
					"cf-turnstile-response": TURNSTILE_PASS,
				});
			const health = async () => {
				const response = await instance.fetch(`${origin}/health/jobs`);
				const { jobs } = (await response.json()) as { jobs: { name: string; state: string }[] };
				return jobs.find((job) => job.name === "request-form-check")?.state;
			};
			const faults: (() => Promise<Response>)[] = [
				async () => new Response("upstream error", { status: 500 }),
				async () => new Response("not JSON"),
				async () => Response.json({ success: false, "error-codes": ["internal-error"] }),
				async () => Response.json({ success: false, "error-codes": ["invalid-input-secret"] }),
			];
			// More tries than one address has requests.
			for (let round = 0; round < 3; round += 1) {
				for (const fault of faults) {
					answer = fault;
					const response = await send();
					expect(response.status).toBe(503);
					const page = await response.text();
					expect(page).toContain("cannot be sent now");
					expect(page).toContain('value="Sent during the fault"');
				}
			}
			expect(await health()).toBe("failed");
			const logged = instance.logs.map((log) => log.message).join("\n");
			expect(logged).toContain("invalid-input-secret");

			// Never answers while the form waits.
			answer = () =>
				new Promise((resolve) =>
					setTimeout(
						() => resolve(Response.json({ success: true, hostname: "track.test" })),
						20_000,
					),
				);
			const slow = await send();
			expect(slow.status).toBe(503);
			await slow.text();

			// A missing token is refused without asking, which says nothing about the secret.
			const missing = await submitTo(instance, workspace, key, { title: "No token" });
			expect(missing.status).toBe(403);
			await missing.text();
			expect(await health()).toBe("failed");

			// A token that is judged and refused shows that the secret works again.
			answer = async () =>
				Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] });
			const refused = await send();
			expect(refused.status).toBe(403);
			await refused.text();
			expect(await health()).toBeUndefined();

			answer = undefined;
			const sent = await send();
			expect(sent.status).toBe(201);
			await sent.text();
			expect(await health()).toBeUndefined();
		} finally {
			await broken.instance.dispose();
		}
	});

	it("files nothing once the form is off or its link replaced", async () => {
		const old = await turnOn();
		await turnOn();
		const replaced = await submit(old, { title: "Late", "cf-turnstile-response": TURNSTILE_PASS });
		expect(replaced.status).toBe(404);
		await replaced.text();
		expect((await snapshot()).issues.some((issue) => issue.title === "Late")).toBe(false);
	});

	it("limits how many requests one client network files", async () => {
		const key = await turnOn();
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			const response = await submit(
				key,
				{ title: `Request ${i}`, "cf-turnstile-response": TURNSTILE_PASS },
				"192.0.2.44",
			);
			statuses.push(response.status);
			await response.text();
		}
		expect(statuses.slice(0, 10)).toEqual(Array(10).fill(201));
		expect(statuses[10]).toBe(429);
	});
});

describe("request form on the public demo", () => {
	it("is not there", async () => {
		const demo = await startTrack(origin, { demo: true });
		try {
			const response = await demo.fetch(`${origin}/request/${workspaceId}/${"a".repeat(32)}`);
			expect(response.status).toBe(404);
			await response.text();
		} finally {
			await demo.dispose();
		}
	});
});
