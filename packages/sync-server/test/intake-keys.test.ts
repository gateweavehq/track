import { runInDurableObject } from "cloudflare:test";
import type { MutationInput } from "@gateweave/track-protocol";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemberProfile } from "../src";
import * as schema from "../src/db/schema";
import { intakeKeyDigest, maintainIntakeKeys } from "../src/intake";
import { isSealedSecret, sealedKeyId, webhookSealer } from "../src/webhook-secrets";
import { freshWorkspace, type Workspace } from "./client";
import { webhookSecretSettings } from "./worker";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};

const TEAM_ID = "team-1";
const KEY_A = "YWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWE=";
const KEY_B = "YmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmI=";

// Purely synthetic keys, generated in the test and never stored anywhere but the workspace
// The form key's shape is 32 hex digits; generated keys carry the test.
const FORM_KEY = "f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0";

function clearSecretKeys() {
	delete webhookSecretSettings.SECRETS_KEY;
	delete webhookSecretSettings.SECRETS_KEY_PREVIOUS;
}

async function restartWorkspace(workspace: Workspace): Promise<Workspace> {
	const { env } = await import("cloudflare:test");
	await runInDurableObject(workspace, (_, state) => state.abort("restart")).catch(() => {});
	const fresh = env.WORKSPACE.get(workspace.id);
	// An RPC settles the fresh object's construction — its wake pass included — before the
	// test reads what the pass wrote.
	await fresh.moveDigest();
	return fresh;
}

async function setup() {
	const workspace = freshWorkspace();
	await workspace.syncMember(owner);
	let n = 0;
	const as = async (mutation: MutationInput) => {
		const result = await workspace.mutate(owner, `client-${owner.id}`, `m-${++n}`, mutation);
		if (!result.ok) throw new Error(`${mutation.name} was refused: ${result.message}`);
		return result;
	};
	await as({ name: "team.create", args: { id: TEAM_ID, key: "ENG", name: "Engineering" } });
	return { workspace, as };
}

async function teamRow(workspace: Workspace) {
	return runInDurableObject(workspace, (_, state) =>
		drizzle(state.storage, { schema })
			.select()
			.from(schema.teams)
			.where(eq(schema.teams.id, TEAM_ID))
			.get(),
	);
}

async function plant(workspace: Workspace, patch: Record<string, unknown>) {
	await runInDurableObject(workspace, (_, state) => {
		const sets = Object.entries(patch)
			.map(([column, value]) => `${column} = '${value}'`)
			.join(", ");
		state.storage.sql.exec(`update teams set ${sets} where id = '${TEAM_ID}'`);
	});
}

async function adminKeys(workspace: Workspace) {
	const result = await workspace.teamIntakeKeys(owner, TEAM_ID);
	if (!result.ok) throw new Error("Keys refused");
	return result.value;
}

const file = (workspace: Workspace, key: string, title = "Export to PDF") =>
	workspace.fileRequest({ via: "form", key, title, description: null, sortOrder: "a5" });

describe("sealing team intake keys", () => {
	beforeEach(clearSecretKeys);
	afterEach(clearSecretKeys);

	it("stores a turned-on form key sealed and digested, while the admin reads it exactly", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, as } = await setup();
		await as({ name: "team.update", args: { id: TEAM_ID, patch: { intakeForm: true } } });

		const { formKey } = await adminKeys(workspace);
		expect(formKey).toMatch(/^[0-9a-f]{32}$/);
		if (!formKey) throw new Error("No key");
		const row = await teamRow(workspace);
		expect(row?.intakeFormKey).toMatch(/^v1\./);
		expect(row?.intakeFormKey).not.toBe(formKey);
		expect(row?.intakeFormKeyHash).toBe(await intakeKeyDigest(formKey));
		// The replica holds neither the key nor its envelope nor the digest.
		const snapshot = await workspace.snapshot(owner);
		expect(JSON.stringify(snapshot)).not.toContain(formKey);
		expect(JSON.stringify(snapshot)).not.toContain(row?.intakeFormKey ?? "never");
		expect(JSON.stringify(snapshot)).not.toContain(row?.intakeFormKeyHash ?? "never");

		expect(await workspace.intakeForm(formKey)).toEqual({
			teamId: TEAM_ID,
			teamName: "Engineering",
		});
		expect(await file(workspace, formKey)).toBe(true);
		expect(await file(workspace, "0".repeat(32))).toBe(false);
	});

	it("keeps an unconfigured deployment's plaintext rows, digested all the same", async () => {
		const { workspace, as } = await setup();
		await as({ name: "team.update", args: { id: TEAM_ID, patch: { intakeForm: true } } });

		const { formKey } = await adminKeys(workspace);
		if (!formKey) throw new Error("No key");
		const row = await teamRow(workspace);
		expect(row?.intakeFormKey).toBe(formKey);
		expect(isSealedSecret(row?.intakeFormKey ?? "")).toBe(false);
		expect(row?.intakeFormKeyHash).toBe(await intakeKeyDigest(formKey));
		expect(await file(workspace, formKey)).toBe(true);
	});

	it("routes a legacy plaintext row before the backfill, and seals it after", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace } = await setup();
		// A row as a workspace held it before the keys sealed: plaintext, no digest.
		await plant(workspace, {
			intake_form_key: FORM_KEY,
			intake_form_key_hash: null,
		});
		await runInDurableObject(workspace, async (_, state) => {
			state.storage.sql.exec(
				`update teams set intake_form_key_hash = null where id = '${TEAM_ID}'`,
			);
			await state.storage.delete("intakeKeyBackfill");
		});

		expect(await workspace.intakeForm(FORM_KEY)).toEqual({
			teamId: TEAM_ID,
			teamName: "Engineering",
		});
		expect(await file(workspace, FORM_KEY)).toBe(true);

		// A restart runs the object's own wake pass, with the sealer scoped as the object scopes it.
		const restarted = await restartWorkspace(workspace);

		const row = await teamRow(restarted);
		expect(row?.intakeFormKey).toMatch(/^v1\./);
		expect(row?.intakeFormKeyHash).toBe(await intakeKeyDigest(FORM_KEY));
		// Nothing of the plaintext survives anywhere in storage.
		const rows = await runInDurableObject(restarted, (_, state) =>
			state.storage.sql.exec("select * from teams").toArray(),
		);
		expect(JSON.stringify(rows)).not.toContain(FORM_KEY);
		// Routing and the admin's read are exactly as before.
		expect(await restarted.intakeForm(FORM_KEY)).toEqual({
			teamId: TEAM_ID,
			teamName: "Engineering",
		});
		expect(await file(restarted, FORM_KEY)).toBe(true);
		expect((await adminKeys(restarted)).formKey).toBe(FORM_KEY);
	});

	it("reseals a row of the previous key when the ring rotates", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, as } = await setup();
		await as({ name: "team.update", args: { id: TEAM_ID, patch: { intakeForm: true } } });
		const { formKey } = await adminKeys(workspace);
		if (!formKey) throw new Error("No key");
		const before = (await teamRow(workspace))?.intakeFormKey ?? "";

		webhookSecretSettings.SECRETS_KEY = KEY_B;
		webhookSecretSettings.SECRETS_KEY_PREVIOUS = KEY_A;
		// The restarted object wakes into the new ring, and its own pass reseals what the
		// previous key still closed.
		const restarted = await restartWorkspace(workspace);
		const sealerB = await webhookSealer(
			{ SECRETS_KEY: KEY_B, SECRETS_KEY_PREVIOUS: KEY_A },
			"test-scope-independent-comparison",
		);

		const row = await teamRow(restarted);
		expect(row?.intakeFormKey).toMatch(/^v1\./);
		expect(row?.intakeFormKey).not.toBe(before);
		expect(sealedKeyId(row?.intakeFormKey ?? "")).toBe(sealerB?.currentId);
		// The key itself never changed: the same link routes, and the admin reads the same value.
		expect(await file(restarted, formKey)).toBe(true);
		expect((await adminKeys(restarted)).formKey).toBe(formKey);
	});

	it("never undoes a team's own change with the row the backfill scanned", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace } = await setup();
		await plant(workspace, { intake_form_key: FORM_KEY, intake_form_key_hash: null });
		await runInDurableObject(workspace, (_, state) => {
			state.storage.sql.exec(
				`update teams set intake_form_key_hash = null where id = '${TEAM_ID}'`,
			);
		});

		// The row changes between the scan and the write — as a renewal would change it: the
		// conditional update writes nothing, and the newer row stands.
		const sealer = await webhookSealer({ SECRETS_KEY: KEY_A }, "test");
		const replacement = "1".repeat(32);
		await runInDurableObject(workspace, async (_, state) => {
			const db = drizzle(state.storage, { schema });
			await maintainIntakeKeys(db, sealer, (fn) => {
				db.update(schema.teams)
					.set({ intakeFormKey: replacement, intakeFormKeyHash: null })
					.where(eq(schema.teams.id, TEAM_ID))
					.run();
				return fn();
			});
		});

		const row = await teamRow(workspace);
		expect(row?.intakeFormKey).toBe(replacement);
		expect(row?.intakeFormKeyHash).toBeNull();
	});

	it("fails a corrupt envelope closed: no routing through it, nothing of it logged", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace } = await setup();
		// An envelope nothing opens, planted whole: malformed ciphertext, never a key.
		await plant(workspace, {
			intake_form_key: "v1.corrupt.cipher.text",
			intake_form_key_hash: await intakeKeyDigest(FORM_KEY),
		});

		const errors: unknown[] = [];
		vi.spyOn(console, "error").mockImplementation((...args) => errors.push(args));
		// Whoever holds the link keeps it — the digest answers them as ever; what the corrupt
		// envelope costs is the admin's read, which answers null rather than anything stored.
		expect(await workspace.intakeForm(FORM_KEY)).toEqual({
			teamId: TEAM_ID,
			teamName: "Engineering",
		});
		const keys = await adminKeys(workspace);
		expect(keys.formKey).toBeNull();
		expect(JSON.stringify(errors)).not.toContain("cipher");
		expect(JSON.stringify(errors)).not.toContain(FORM_KEY);
		vi.restoreAllMocks();
	});

	it("refuses to turn a way in while the configured key is broken, storing nothing", async () => {
		webhookSecretSettings.SECRETS_KEY = "not-base64!!!";
		const { workspace } = await setup();
		let n = 100;
		const result = await workspace.mutate(owner, `client-${owner.id}`, `m-${++n}`, {
			name: "team.update",
			args: { id: TEAM_ID, patch: { intakeForm: true } },
		});
		expect(result).toMatchObject({ ok: false, reason: "invalid" });
		if (result.ok) throw new Error("Turned on unsealed");
		expect(result.message).toContain("key sealing is unavailable");
		expect(result.message).not.toContain("not-base64");
		const row = await teamRow(workspace);
		expect(row?.intakeFormKey).toBeNull();
		expect(row?.intakeFormKeyHash).toBeNull();
	});

	it("resumes a long backfill across a restart, one page at a time", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace } = await setup();
		// 105 plaintext legacy rows over as many teams, planted whole and synthetic.
		await runInDurableObject(workspace, async (_, state) => {
			for (let n = 0; n < 105; n++) {
				const key = (n + 4096).toString(16).padStart(32, "0");
				state.storage.sql.exec(
					`insert into teams (id, key, name, intake_form_key, intake_followers, issue_counter, created_at, updated_at)
					 values ('planted-${n}', 'K${n}', 'Team ${n}', '${key}', '[]', 0, 1, 1)`,
				);
			}
			await state.storage.delete("intakeKeyBackfill");
		});

		// The wake pass covers the first page and no more; the object's own alarm continues it.
		const restarted = await restartWorkspace(workspace);
		const afterFirst = await runInDurableObject(restarted, (_, state) =>
			drizzle(state.storage, { schema })
				.select({ hash: schema.teams.intakeFormKeyHash })
				.from(schema.teams)
				.all()
				.filter((row) => row.hash !== null),
		);
		expect(afterFirst.length).toBeGreaterThan(0);
		expect(afterFirst.length).toBeLessThan(105);

		const { runDurableObjectAlarm } = await import("cloudflare:test");
		await runDurableObjectAlarm(restarted);

		const rows = await runInDurableObject(restarted, (_, state) =>
			drizzle(state.storage, { schema })
				.select({
					key: schema.teams.intakeFormKey,
					hash: schema.teams.intakeFormKeyHash,
				})
				.from(schema.teams)
				.all(),
		);
		const keyed = rows.filter((row) => row.key !== null);
		expect(keyed.length).toBe(105);
		for (const row of keyed) {
			expect(row.key).toMatch(/^v1\./);
			expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
		}
	});

	it("keeps each channel on its own key, the email's digested likewise", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, as } = await setup();
		await as({
			name: "team.update",
			args: { id: TEAM_ID, patch: { intakeForm: true, intakeEmail: true } },
		});

		const keys = await adminKeys(workspace);
		if (!keys.formKey || !keys.emailKey) throw new Error("No keys");
		const row = await teamRow(workspace);
		expect(row?.intakeEmailKey).toMatch(/^v1\./);
		expect(row?.intakeEmailKeyHash).toBe(await intakeKeyDigest(keys.emailKey));
		expect(await workspace.intakeEmail(keys.emailKey)).toEqual({
			teamId: TEAM_ID,
			teamName: "Engineering",
		});
		expect(await workspace.intakeEmail(keys.formKey)).toBeNull();
		expect(await workspace.intakeForm(keys.emailKey)).toBeNull();
	});

	it("files nothing through a key a renewal retired, even mid-flight", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, as } = await setup();
		await as({ name: "team.update", args: { id: TEAM_ID, patch: { intakeForm: true } } });
		const first = (await adminKeys(workspace)).formKey;
		if (!first) throw new Error("No key");

		await as({ name: "team.update", args: { id: TEAM_ID, patch: { intakeForm: true } } });
		const renewed = (await adminKeys(workspace)).formKey;
		expect(renewed).not.toBe(first);
		expect(await workspace.intakeForm(first)).toBeNull();
		expect(await file(workspace, first)).toBe(false);
		expect(await file(workspace, renewed ?? "")).toBe(true);
	});
	it("revalidates membership inside the write, not the row the queue captured", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace } = await setup();
		const alice: MemberProfile = {
			id: "user-alice",
			name: "Alice Admin",
			email: "alice@example.com",
			image: null,
			role: "admin",
		};
		await workspace.syncMember(alice);

		// The mutation's sealing preparation is asynchronous, so its write lands after the
		// synchronous SQL here — exactly the window a role or membership change can fall into
		// while a mutation queues. What the transaction grants must be the row inside it.
		const result = await runInDurableObject(workspace, async (instance, state) => {
			const pending = instance.mutate(alice, "client-alice", "m-turn-on", {
				name: "team.update",
				args: { id: TEAM_ID, patch: { intakeForm: true } },
			});
			state.storage.sql.exec("update members set removed_at = 1 where user_id = 'user-alice'");
			return pending;
		});
		expect(result.ok).toBe(false);
		// And nothing of a key was written for her.
		const row = await teamRow(workspace);
		expect(row?.intakeFormKey).toBeNull();
		expect(row?.intakeFormKeyHash).toBeNull();

		// A member in good standing still turns it on, digest and all (the positive control).
		const turned = await workspace.mutate(owner, "client-owner", "m-turn-on-2", {
			name: "team.update",
			args: { id: TEAM_ID, patch: { intakeForm: true } },
		});
		expect(turned.ok).toBe(true);
		expect((await teamRow(workspace))?.intakeFormKeyHash).toMatch(/^[0-9a-f]{64}$/);
	});

	it("takes a twice-delivered mail once, however the deliveries race", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, as } = await setup();
		await as({ name: "team.update", args: { id: TEAM_ID, patch: { intakeEmail: true } } });
		const { emailKey } = await adminKeys(workspace);
		if (!emailKey) throw new Error("No email key");
		const deliveryId = "ab".repeat(32);
		// Both deliveries pass the early check before either writes — their digests resolve
		// beside the transactions — so the second meets the receipt only inside its own write.
		const [first, second] = await Promise.all([
			workspace.fileRequest({
				via: "email",
				key: emailKey,
				title: "Printer broken",
				description: null,
				sortOrder: "a5",
				deliveryId,
			}),
			workspace.fileRequest({
				via: "email",
				key: emailKey,
				title: "Printer broken",
				description: null,
				sortOrder: "a6",
				deliveryId,
			}),
		]);
		expect(first).toBe(true);
		expect(second).toBe(true);
		const filed = (await workspace.snapshot(owner)).issues.filter(
			(issue) => issue.title === "Printer broken",
		);
		expect(filed).toHaveLength(1);
	});

	it("keeps a request valid when only the key's stored representation changed", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, as } = await setup();
		await as({ name: "team.update", args: { id: TEAM_ID, patch: { intakeForm: true } } });
		const { formKey } = await adminKeys(workspace);
		if (!formKey) throw new Error("No form key");
		// A resolution as a filing read it before rotation: the envelope of the old key.
		const beforeRow = await teamRow(workspace);
		const staleResolution = {
			teamId: TEAM_ID,
			teamName: "Engineering",
			storedKey: beforeRow?.intakeFormKey ?? "",
			digest: await intakeKeyDigest(formKey),
		};
		webhookSecretSettings.SECRETS_KEY = KEY_B;
		webhookSecretSettings.SECRETS_KEY_PREVIOUS = KEY_A;
		const restarted = await restartWorkspace(workspace);
		const afterRow = await teamRow(restarted);
		// The reseal changed only representation: same digest, other ciphertext.
		expect(afterRow?.intakeFormKey).not.toBe(staleResolution.storedKey);
		expect(afterRow?.intakeFormKeyHash).toBe(staleResolution.digest);

		const outcome = await runInDurableObject(restarted, async (_, state) => {
			const db = drizzle(state.storage, { schema });
			const { fileRequest } = await import("../src/intake");
			return fileRequest(
				db,
				{
					via: "form",
					key: formKey,
					title: "Representation race",
					description: null,
					sortOrder: "a5",
					requester: null,
					deliveryId: null,
				},
				staleResolution,
				Date.now(),
			);
		});
		expect(outcome).not.toBeNull();
	});
	it("answers a delivered mail as filed even when the route turned off first", async () => {
		webhookSecretSettings.SECRETS_KEY = KEY_A;
		const { workspace, as } = await setup();
		await as({ name: "team.update", args: { id: TEAM_ID, patch: { intakeEmail: true } } });
		const { emailKey } = await adminKeys(workspace);
		if (!emailKey) throw new Error("No email key");
		const deliveryId = "cd".repeat(32);
		expect(
			await workspace.fileRequest({
				via: "email",
				key: emailKey,
				title: "Once",
				description: null,
				sortOrder: "a5",
				deliveryId,
			}),
		).toBe(true);

		// The address is turned off, and then the same mail is delivered again: the receipt
		// answers it as filed, though no resolution remains for the key at all.
		await as({ name: "team.update", args: { id: TEAM_ID, patch: { intakeEmail: false } } });
		expect(
			await workspace.fileRequest({
				via: "email",
				key: emailKey,
				title: "Once",
				description: null,
				sortOrder: "a6",
				deliveryId,
			}),
		).toBe(true);
		// A mail never delivered still answers false where nothing routes.
		expect(
			await workspace.fileRequest({
				via: "email",
				key: emailKey,
				title: "Never",
				description: null,
				sortOrder: "a7",
				deliveryId: "ef".repeat(32),
			}),
		).toBe(false);
		expect(
			(await workspace.snapshot(owner)).issues.filter((issue) => issue.title === "Once"),
		).toHaveLength(1);
	});
});
