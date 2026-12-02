import type { ActivityChange, ActivitySource } from "@gateweave/track-protocol";
import { eq, sql } from "drizzle-orm";
import * as schema from "./db/schema";
import type { ChangeSet } from "./log";
import { type Db, toActivity } from "./state";

/** Changes by one person to one field within this time of each other share one entry. */
export const ACTIVITY_MERGE_WINDOW_MS = 5 * 60 * 1000;

export type MergeDecision =
	/** Start a new entry. */
	| { kind: "append" }
	/** The latest entry already says it. */
	| { kind: "skip" }
	/** Rewrite the latest entry to end at the new value. */
	| { kind: "replace"; change: ActivityChange }
	/** The change undoes the latest entry, so drop it. */
	| { kind: "remove" };

const append: MergeDecision = { kind: "append" };

interface LatestEntry {
	actorId: string;
	change: ActivityChange;
	proposedBy: string | null;
	source?: ActivitySource | null;
	undo?: schema.ActivityUndo | null;
	updatedAt: number;
}

interface IssueOrigin {
	creatorId: string;
	createdAt: number;
}

function isDraftingChange(
	issue: IssueOrigin,
	actorId: string,
	change: ActivityChange,
	now: number,
): boolean {
	return (
		(change.type === "title" || change.type === "description") &&
		actorId === issue.creatorId &&
		now - issue.createdAt <= ACTIVITY_MERGE_WINDOW_MS
	);
}

/**
 * Decides how a change joins an issue's history, given its latest entry. Saving as you type,
 * clicking through statuses or toggling a label then reads as one change, and a change that is
 * put back leaves no trace. Edits to the title and description right after creating an issue
 * are part of writing it, so they are not recorded at all. An accepted proposal is always an
 * entry of its own, so the history keeps whose idea it was, and so is a change from GitHub, which
 * keeps the pull request or commit it came from.
 */
export function mergeActivity(
	latest: LatestEntry | undefined,
	issue: IssueOrigin,
	actorId: string,
	change: ActivityChange,
	now: number,
	proposedBy: string | null = null,
	source: ActivitySource | null = null,
): MergeDecision {
	if (proposedBy !== null || source !== null) return append;
	if (!latest) {
		return isDraftingChange(issue, actorId, change, now) ? { kind: "skip" } : append;
	}
	if (
		latest.actorId !== actorId ||
		latest.proposedBy !== null ||
		(latest.source ?? null) !== null ||
		(latest.undo ?? null) !== null ||
		now - latest.updatedAt > ACTIVITY_MERGE_WINDOW_MS
	) {
		return { kind: "append" };
	}

	const previous = latest.change;
	switch (change.type) {
		case "undoBatch":
			return append;
		case "comment":
			return previous.type === "comment" && previous.commentId === change.commentId
				? { kind: "skip" }
				: append;
		case "description":
			return previous.type === "description" ? { kind: "skip" } : { kind: "append" };
		case "label":
			if (previous.type !== "label" || previous.labelId !== change.labelId)
				return { kind: "append" };
			return previous.added === change.added ? { kind: "skip" } : { kind: "remove" };
		case "relation":
			if (
				previous.type !== "relation" ||
				previous.kind !== change.kind ||
				previous.issueId !== change.issueId
			)
				return { kind: "append" };
			return previous.added === change.added ? { kind: "skip" } : { kind: "remove" };
		case "signal":
			return append;
		case "intake":
			// A request leaves intake once, and is never put back.
			return append;
		case "archived":
			// Archiving and restoring at once leaves no trace.
			if (previous.type !== "archived") return append;
			return previous.archived === change.archived ? { kind: "skip" } : { kind: "remove" };
		case "title":
			return previous.type === "title" ? retarget({ ...change, from: previous.from }) : append;
		case "status":
			return previous.type === "status" ? retarget({ ...change, from: previous.from }) : append;
		case "priority":
			return previous.type === "priority" ? retarget({ ...change, from: previous.from }) : append;
		case "assignee":
			return previous.type === "assignee" ? retarget({ ...change, from: previous.from }) : append;
		case "project":
			return previous.type === "project" ? retarget({ ...change, from: previous.from }) : append;
		case "cycle":
			return previous.type === "cycle" ? retarget({ ...change, from: previous.from }) : append;
		case "parent":
			return previous.type === "parent" ? retarget({ ...change, from: previous.from }) : append;
		case "startDate":
			return previous.type === "startDate" ? retarget({ ...change, from: previous.from }) : append;
		case "dueDate":
			return previous.type === "dueDate" ? retarget({ ...change, from: previous.from }) : append;
		case "estimate":
			return previous.type === "estimate" ? retarget({ ...change, from: previous.from }) : append;
	}
}

function retarget(change: Extract<ActivityChange, { from: unknown; to: unknown }>): MergeDecision {
	return change.from === change.to ? { kind: "remove" } : { kind: "replace", change };
}

export type ActivityRecording =
	| { candidates: schema.ActivityRow[] }
	| { undoOfActivityId: string }
	| { standalone: true };

/**
 * Adds a change to an issue's history. Runs inside the mutation's transaction. `proposedBy` is
 * the agent whose proposal the actor accepted, if any, and `source` the pull request or commit
 * behind a change GitHub made.
 */
export function recordActivity(
	db: Db,
	changes: ChangeSet,
	issue: schema.IssueRow,
	actorId: string,
	change: ActivityChange,
	proposedBy: string | null = null,
	source: ActivitySource | null = null,
	history?: ActivityRecording,
): void {
	// Undo candidates need their own entries, but the creator's initial drafting still has no entry.
	const possibleDraft =
		history &&
		"candidates" in history &&
		proposedBy === null &&
		source === null &&
		isDraftingChange(issue, actorId, change, changes.now);
	const latest =
		history && !possibleDraft
			? undefined
			: db
					.select()
					.from(schema.activities)
					.where(eq(schema.activities.issueId, issue.id))
					.orderBy(sql`rowid desc`)
					.limit(1)
					.get();
	if (possibleDraft && !latest) return;

	const decision = history
		? append
		: mergeActivity(latest, issue, actorId, change, changes.now, proposedBy, source);
	if (decision.kind === "skip") return;

	if (decision.kind === "append" || !latest) {
		const row: schema.ActivityRow = {
			id: crypto.randomUUID(),
			issueId: issue.id,
			actorId,
			change,
			proposedBy,
			source,
			undo: history && "undoOfActivityId" in history ? history : null,
			createdAt: changes.now,
			updatedAt: changes.now,
		};
		db.insert(schema.activities).values(row).run();
		changes.put("activity", toActivity(row));
		if (history && "candidates" in history) history.candidates.push(row);
	} else if (decision.kind === "replace") {
		const row = db
			.update(schema.activities)
			.set({ change: decision.change, updatedAt: changes.now })
			.where(eq(schema.activities.id, latest.id))
			.returning()
			.get();
		if (row) changes.put("activity", toActivity(row));
	} else {
		db.delete(schema.activities).where(eq(schema.activities.id, latest.id)).run();
		changes.delete("activity", latest.id);
	}
}
