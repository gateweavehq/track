import { runInDurableObject } from "cloudflare:test";
import type { MutationInput } from "@gateweave/track-protocol";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";
import type { MemberProfile } from "../src";
import * as schema from "../src/db/schema";
import { readActiveHolds } from "../src/holds";
import { freshWorkspace, TestClient } from "./client";

const owner: MemberProfile = {
	id: "user-owner",
	name: "Olivia Owner",
	email: "olivia@example.com",
	image: null,
	role: "owner",
};
const adminPerson: MemberProfile = {
	...owner,
	id: "user-admin",
	name: "Adam Admin",
	role: "admin",
};
const alice: MemberProfile = { ...owner, id: "user-alice", name: "Alice", role: "member" };
const triage: MemberProfile = { ...owner, id: "user-triage", name: "Triage", role: "agent" };

const TEAM_ID = "team-eng";

type Workspace = ReturnType<typeof freshWorkspace>;

async function holdsDb<T>(workspace: Workspace, read: (db: never) => T): Promise<T> {
	return runInDurableObject(workspace, (_instance, state) =>
		read(drizzle(state.storage, { schema }) as never),
	);
}

async function activeHolds(workspace: Workspace) {
	return holdsDb(workspace, (db) =>
		readActiveHolds(db as never as Parameters<typeof readActiveHolds>[0]),
	);
}

async function allRows(workspace: Workspace) {
	return holdsDb(workspace, (db) =>
		(db as unknown as ReturnType<typeof drizzle>).select().from(schema.holds).all(),
	);
}

async function stateRows(workspace: Workspace) {
	return holdsDb(workspace, (db) =>
		(db as unknown as ReturnType<typeof drizzle>).select().from(schema.holdState).all(),
	);
}

async function withWorkspace() {
	const workspace = freshWorkspace();
	const admin = await TestClient.live(workspace, owner);
	await workspace.syncMember(adminPerson);
	await workspace.syncMember(alice);
	await workspace.syncMember(triage);
	await admin.apply({
		name: "team.create",
		args: { id: TEAM_ID, key: "ENG", name: "Engineering" },
	});
	return { workspace, admin };
}

const initEntries = () => [
	{ id: "hold-1", label: "release:web-1.2.0", kind: "release" as const },
	{ id: "hold-2", label: "incident:db-failover", kind: "incident" as const },
];

function initialize(entries: ReturnType<typeof initEntries> | [] = []): MutationInput {
	return { name: "holds.initialize", args: { entries } } as MutationInput;
}

describe("workspace holds", () => {
	it("reads unknown as null until the one deliberate initialization", async () => {
		const { workspace } = await withWorkspace();
		expect(await activeHolds(workspace)).toBeNull();
		expect(await stateRows(workspace)).toEqual([]);
	});

	it("initializes explicitly empty as a positive empty snapshot, once", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(initialize([]));
		expect(await activeHolds(workspace)).toEqual([]);
		const state = await stateRows(workspace);
		expect(state).toHaveLength(1);
		expect(state[0]?.initializedBy).toBe(owner.id);

		const again = await admin.mutate(initialize([]));
		expect(again).toMatchObject({ type: "reject", reason: "conflict" });
	});

	it("initializes atomically with the observed active entries", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(initialize(initEntries()));
		const active = await activeHolds(workspace);
		// The active set is a set: order is the storage's, not the contract's.
		expect(active?.map((row) => [row.label, row.kind]).sort()).toEqual([
			["incident:db-failover", "incident"],
			["release:web-1.2.0", "release"],
		]);
		for (const row of active ?? []) {
			expect(row.createdBy).toBe(owner.id);
			expect(row.clearedAt).toBeNull();
		}
	});

	it("rolls a failed initialization back whole: nothing is written, the unknown stays", async () => {
		const { workspace, admin } = await withWorkspace();
		const contradictory = initialize([
			{ id: "hold-a", label: "release:same", kind: "release" },
			{ id: "hold-b", label: "release:same", kind: "incident" },
		]);
		const failed = await admin.mutate(contradictory);
		expect(failed).toMatchObject({ type: "reject", reason: "invalid" });
		expect(await activeHolds(workspace)).toBeNull();
		expect(await stateRows(workspace)).toEqual([]);
		expect(await allRows(workspace)).toEqual([]);

		// And the initialization is still there to be made, deliberately.
		await admin.apply(initialize(initEntries()));
		expect((await activeHolds(workspace))?.length).toBe(2);
	});

	it("refuses members and agents alike, people before roles", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(initialize([]));
		const asAlice = await TestClient.live(workspace, alice);
		const asAgent = await TestClient.live(workspace, triage);
		const set = {
			name: "holds.set",
			args: { id: "hold-x", label: "release:x", kind: "release" },
		} as MutationInput;

		const memberInit = await asAlice.mutate(initialize([]));
		expect(memberInit).toMatchObject({ type: "reject", reason: "forbidden" });
		expect((memberInit as { message?: string }).message).toMatch(/owners and admins/);
		const memberSet = await asAlice.mutate(set);
		expect(memberSet).toMatchObject({ type: "reject", reason: "forbidden" });
		const memberClear = await asAlice.mutate({
			name: "holds.clear",
			args: { id: "hold-1" },
		} as MutationInput);
		expect(memberClear).toMatchObject({ type: "reject", reason: "forbidden" });

		for (const mutation of [
			initialize([]),
			set,
			{ name: "holds.clear", args: { id: "hold-1" } } as MutationInput,
		]) {
			const refused = await asAgent.mutate(mutation);
			expect(refused).toMatchObject({ type: "reject", reason: "forbidden" });
			expect((refused as { message?: string }).message).toMatch(/Only people/);
		}

		const asAdmin = await TestClient.live(workspace, adminPerson);
		await asAdmin.apply(set);
		expect((await activeHolds(workspace))?.map((row) => row.label)).toEqual(["release:x"]);
	});

	it("refuses set and clear while unknown", async () => {
		const { workspace, admin } = await withWorkspace();
		const set = await admin.mutate({
			name: "holds.set",
			args: { id: "hold-x", label: "release:x", kind: "release" },
		} as MutationInput);
		expect(set).toMatchObject({ type: "reject", reason: "conflict" });
		const clear = await admin.mutate({
			name: "holds.clear",
			args: { id: "hold-x" },
		} as MutationInput);
		expect(clear).toMatchObject({ type: "reject", reason: "conflict" });
		expect(await allRows(workspace)).toEqual([]);
	});

	it("keeps one active hold per label, redeclaring only after a clear", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(initialize(initEntries()));
		const duplicate = await admin.mutate({
			name: "holds.set",
			args: { id: "hold-3", label: "release:web-1.2.0", kind: "release" },
		} as MutationInput);
		expect(duplicate).toMatchObject({ type: "reject", reason: "conflict" });

		const reusedId = await admin.mutate({
			name: "holds.set",
			args: { id: "hold-1", label: "release:other", kind: "release" },
		} as MutationInput);
		expect(reusedId).toMatchObject({ type: "reject", reason: "conflict" });

		await admin.apply({ name: "holds.clear", args: { id: "hold-1" } } as MutationInput);
		expect((await activeHolds(workspace))?.map((row) => row.label)).toEqual([
			"incident:db-failover",
		]);

		await admin.apply({
			name: "holds.set",
			args: { id: "hold-4", label: "release:web-1.2.0", kind: "release" },
		} as MutationInput);
		expect((await activeHolds(workspace))?.map((row) => row.label).sort()).toEqual([
			"incident:db-failover",
			"release:web-1.2.0",
		]);
	});

	it("retains every row as audit: cleared holds keep who cleared them and when", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(initialize(initEntries()));
		await admin.apply({ name: "holds.clear", args: { id: "hold-1" } } as MutationInput);

		const rows = await allRows(workspace);
		expect(rows).toHaveLength(2);
		const cleared = rows.find((row) => row.id === "hold-1");
		expect(cleared?.clearedAt).not.toBeNull();
		expect(cleared?.clearedBy).toBe(owner.id);
		expect(cleared?.createdBy).toBe(owner.id);

		const again = await admin.mutate({
			name: "holds.clear",
			args: { id: "hold-1" },
		} as MutationInput);
		expect(again).toMatchObject({ type: "reject", reason: "conflict" });
		const missing = await admin.mutate({
			name: "holds.clear",
			args: { id: "hold-missing" },
		} as MutationInput);
		expect(missing).toMatchObject({ type: "reject", reason: "not_found" });
	});

	it("does not replicate holds to connected replicas", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(initialize(initEntries()));
		const snapshot = await workspace.snapshot(owner);
		expect(JSON.stringify(snapshot)).not.toContain("db-failover");
	});

	it("caps active holds at the shared limit: the 16th lands, the 17th is a typed conflict", async () => {
		const { workspace, admin } = await withWorkspace();
		await admin.apply(initialize([]));
		const set = (n: number) =>
			({
				name: "holds.set",
				args: { id: `hold-${n}`, label: `release:n${n}`, kind: "release" },
			}) as MutationInput;
		for (let n = 1; n <= 16; n++) await admin.apply(set(n));
		expect((await activeHolds(workspace))?.length).toBe(16);

		const seventeenth = await admin.mutate(set(17));
		expect(seventeenth).toMatchObject({ type: "reject", reason: "conflict" });
		expect((seventeenth as { message?: string }).message).toMatch(/at most 16/);
		// No rejected extra row: the refusal wrote nothing, not even a cleared one.
		expect((await allRows(workspace)).filter((row) => row.id === "hold-17")).toEqual([]);
		expect((await activeHolds(workspace))?.length).toBe(16);

		// A clear frees the slot: the same seventeenth now lands.
		await admin.apply({ name: "holds.clear", args: { id: "hold-1" } } as MutationInput);
		await admin.apply(set(17));
		const active = await activeHolds(workspace);
		expect(active?.length).toBe(16);
		expect(active?.some((row) => row.id === "hold-17")).toBe(true);
		expect(active?.some((row) => row.id === "hold-1")).toBe(false);
	});

	it("survives no partial initialization when a write after the first hold really fails", async () => {
		const { workspace, admin } = await withWorkspace();
		// A synthetic SQLite trigger fails exactly the second fixture id — after the marker row
		// and the first hold have both really been written inside the same transaction — and its
		// WHEN clause also proves the first hold is visible there: the failure carries the
		// marker only when the uncommitted row is readable inside the transaction itself.
		await holdsDb(workspace, (db) => {
			(db as unknown as ReturnType<typeof drizzle>).run(
				sql`create trigger fail_second_hold_insert before insert on holds
					when new.id = 'hold-2' and exists (select 1 from holds where id = 'hold-1')
					begin select raise(abort, 'synthetic-after-first-hold'); end`,
			);
		});
		// Through the object's own RPC, as the server's other writers call it: a storage failure
		// is no typed rejection — it is the catastrophic throw it should be — and the rollback
		// is what the transaction owes the workspace.
		let rejection: unknown;
		try {
			await workspace.mutate(owner, "owner-browser", "mutation-failing-init", {
				name: "holds.initialize",
				args: { entries: initEntries() },
			});
		} catch (error) {
			rejection = error;
		}
		expect(rejection).toBeDefined();
		// The harness exposes the trigger's own words: the failure really is the synthetic one,
		// fired after the first hold was visible inside the transaction.
		expect(String(rejection)).toContain("synthetic-after-first-hold");
		// Nothing survives: no marker, no rows — not even the first hold, whose insert had
		// genuinely succeeded before the failure — and the read is still the unknown null.
		expect(await stateRows(workspace)).toEqual([]);
		expect(await allRows(workspace)).toEqual([]);
		expect(await activeHolds(workspace)).toBeNull();

		await holdsDb(workspace, (db) => {
			(db as unknown as ReturnType<typeof drizzle>).run(sql`drop trigger fail_second_hold_insert`);
		});
		await admin.apply(initialize(initEntries()));
		expect((await activeHolds(workspace))?.length).toBe(2);
	});
});
