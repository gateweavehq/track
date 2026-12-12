/**
 * Workspace-wide operational holds — releases and incidents — as human owners or admins
 * declare them. The rows are internal to the workspace object: nothing replicates them, no
 * HTTP, MCP or mirroring reads them yet, and the only reader is this module's fail-closed
 * helper. The cross-product projection that will carry them is a separate slice.
 *
 * The state's first fact is whether it is known at all. A migrated workspace starts unknown:
 * no initialization row, and the read answers null — never an empty set — because empty is a
 * positive statement that only a deliberate human reconciliation may make. Set and clear
 * require the initialized state too: a write ahead of it would corrupt exactly the unknown
 * the initialization is meant to retire.
 */
import { MAX_ACTIVE_HOLDS, type MutationArgs } from "@gateweave/track-protocol";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "./db/schema";
import type { Actor } from "./mutations";
import { MutationRejected } from "./rejected";
import type { Db } from "./state";

export type HoldRow = typeof schema.holds.$inferSelect;

const STATE_ID = "workspace";

/**
 * The fail-closed internal read: null while the state is unknown — initialization has not
 * happened — and the exact active set once it has, empty or not. A consumer never mistakes
 * one for the other, because only one of them is null.
 */
export function readActiveHolds(db: Db): HoldRow[] | null {
	const state = db.select().from(schema.holdState).where(eq(schema.holdState.id, STATE_ID)).get();
	if (!state) return null;
	return db.select().from(schema.holds).where(isNull(schema.holds.clearedAt)).all();
}

function requireInitialized(db: Db): void {
	const state = db
		.select({ id: schema.holdState.id })
		.from(schema.holdState)
		.where(eq(schema.holdState.id, STATE_ID))
		.get();
	if (!state) {
		throw new MutationRejected(
			"conflict",
			"Hold state is not initialized; reconcile existing sources and initialize first",
		);
	}
}

/**
 * The one deliberate initialization, atomic with its first snapshot: the marker row and the
 * observed active entries land together or not at all. An explicitly empty entries array is
 * the positive empty snapshot. A second initialization is a conflict — the state is already
 * known — and a snapshot that contradicts itself fails the whole write, leaving the unknown
 * exactly as it was.
 */
export function initializeHolds(
	db: Db,
	now: number,
	actor: Actor,
	args: MutationArgs<"holds.initialize">,
): void {
	const existing = db
		.select({ id: schema.holdState.id })
		.from(schema.holdState)
		.where(eq(schema.holdState.id, STATE_ID))
		.get();
	if (existing) throw new MutationRejected("conflict", "Hold state is already initialized");
	const labels = new Set<string>();
	const ids = new Set<string>();
	for (const entry of args.entries) {
		if (labels.has(entry.label)) {
			throw new MutationRejected("invalid", `Duplicate hold label in the snapshot: ${entry.label}`);
		}
		if (ids.has(entry.id)) {
			throw new MutationRejected("invalid", "Duplicate hold id in the snapshot");
		}
		labels.add(entry.label);
		ids.add(entry.id);
	}
	db.insert(schema.holdState)
		.values({ id: STATE_ID, initializedBy: actor.member.userId, initializedAt: now })
		.run();
	for (const entry of args.entries) {
		db.insert(schema.holds)
			.values({
				id: entry.id,
				label: entry.label,
				kind: entry.kind,
				createdBy: actor.member.userId,
				createdAt: now,
				clearedAt: null,
				clearedBy: null,
			})
			.run();
	}
}

/**
 * Declares a hold. The label is the hold's live identity: one active hold per label, checked
 * inside the transaction so a duplicate answers with the typed conflict rather than a storage
 * error. A cleared label may be declared again — the retained rows tell them apart.
 */
export function setHold(db: Db, now: number, actor: Actor, args: MutationArgs<"holds.set">): void {
	requireInitialized(db);
	const taken = db
		.select({ id: schema.holds.id })
		.from(schema.holds)
		.where(eq(schema.holds.id, args.id))
		.get();
	if (taken) throw new MutationRejected("conflict", "A hold with this id already exists");
	const active = db
		.select({ id: schema.holds.id })
		.from(schema.holds)
		.where(and(eq(schema.holds.label, args.label), isNull(schema.holds.clearedAt)))
		.get();
	if (active) {
		throw new MutationRejected("conflict", `The hold label is already active: ${args.label}`);
	}
	// The cap is the consumer contract's as much as the workspace's: one number, defined once,
	// and a set that would outgrow it is a typed conflict before anything is written. A clear
	// frees the slot, so the refusal is never permanent.
	const count = db
		.select({ id: schema.holds.id })
		.from(schema.holds)
		.where(isNull(schema.holds.clearedAt))
		.all().length;
	if (count >= MAX_ACTIVE_HOLDS) {
		throw new MutationRejected(
			"conflict",
			`A workspace carries at most ${MAX_ACTIVE_HOLDS} active holds; clear one first`,
		);
	}
	db.insert(schema.holds)
		.values({
			id: args.id,
			label: args.label,
			kind: args.kind,
			createdBy: actor.member.userId,
			createdAt: now,
			clearedAt: null,
			clearedBy: null,
		})
		.run();
}

/**
 * Clears a hold by its id. Clearing writes rather than deletes: the row stays, with who
 * cleared it and when, so was-held-then-cleared can never read as never-held. Clearing what
 * is already cleared — or was never there — is a typed refusal, not a silent success.
 */
export function clearHold(
	db: Db,
	now: number,
	actor: Actor,
	args: MutationArgs<"holds.clear">,
): void {
	requireInitialized(db);
	const row = db.select().from(schema.holds).where(eq(schema.holds.id, args.id)).get();
	if (!row) throw new MutationRejected("not_found", "Hold not found");
	if (row.clearedAt !== null) throw new MutationRejected("conflict", "Hold is already cleared");
	db.update(schema.holds)
		.set({ clearedAt: now, clearedBy: actor.member.userId })
		.where(eq(schema.holds.id, row.id))
		.run();
}
