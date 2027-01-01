/**
 * Status boards (AGT-363): what an outside program says it is doing, posted whole by key.
 * A post replaces the board of its key. The board is a document: rows are never written one
 * at a time, so two posts at once end as one whole board or the other, never a mix. Boards
 * are not shared mutable state, so they do not travel the oplog: the overview asks for them.
 */

import type { StatusBoard } from "@gateweave/track-protocol";
import {
	BOARDS_PER_WORKSPACE,
	type BoardPost,
	boardKey,
	boardPost,
} from "@gateweave/track-protocol";
import { asc, sql } from "drizzle-orm";
import * as v from "valibot";
import { statusBoards } from "./db/schema";
import type { Db } from "./state";
export type StoredBoard = StatusBoard;

export type PutBoardResult = { status: 200 } | { status: 400 } | { status: 409 };

/**
 * Writes the board of `key` whole, replacing what the key held. The count check and the write
 * are one statement, so two first posts at once cannot both pass the workspace's limit: the
 * loser's select yields no row, nothing is written, and its changes count is zero.
 */
export function putStatusBoard(db: Db, key: string, input: unknown, now: number): PutBoardResult {
	// The route checks the key as well; a restored export comes past the route.
	if (!boardKey.test(key)) return { status: 400 };
	const parsed = v.safeParse(boardPost, input);
	if (!parsed.success) return { status: 400 };
	const post = parsed.output;
	// Untagged posts keep the original array layout. The object also works for an empty board.
	const sections = JSON.stringify(
		post.lang ? { lang: post.lang, sections: post.sections } : post.sections,
	);
	const written = db.all(
		sql`insert into status_boards (key, title, as_of, sections, updated_at)
		select ${key}, ${post.title}, ${post.asOf}, ${sections}, ${now}
		where (select count(*) from status_boards) < ${BOARDS_PER_WORKSPACE}
			or exists (select 1 from status_boards where key = ${key})
		on conflict (key) do update set
			title = excluded.title,
			as_of = excluded.as_of,
			sections = excluded.sections,
			updated_at = excluded.updated_at
		returning key`,
	);
	return written.length === 1 ? { status: 200 } : { status: 409 };
}

/** The boards of the workspace, by key so the order is stable between reads. */
export function listStatusBoards(db: Db): StoredBoard[] {
	return db
		.select()
		.from(statusBoards)
		.orderBy(asc(statusBoards.key))
		.all()
		.map((row) => {
			const content = row.sections as Pick<BoardPost, "sections" | "lang"> | BoardPost["sections"];
			return {
				key: row.key,
				title: row.title,
				asOf: row.asOf,
				...(Array.isArray(content) ? { sections: content } : content),
				updatedAt: row.updatedAt,
			};
		});
}

/** Removes a board, by a member with the workspace's admin rights. Answers whether it was there. */
export function removeStatusBoard(db: Db, key: string): boolean {
	return db.all(sql`delete from status_boards where key = ${key} returning key`).length === 1;
}
