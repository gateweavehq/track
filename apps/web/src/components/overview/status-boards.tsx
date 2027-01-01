/**
 * The overview's status boards (AGT-363): what each outside program says it is doing, posted
 * whole by bearer key. The words are the program's own; they show as plain text, never as
 * Markdown or HTML. Rows needing attention come first, state is a word and never a colour
 * alone, and a board whose time is older than half an hour says it may be old.
 */
import type { BoardRow, BoardSection, StatusBoard } from "@gateweave/track-protocol";
import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import { formatRelative } from "#/lib/dates";
import { getStatusBoards, removeStatusBoard } from "#/lib/status-boards";

/** A board this old or older says plainly that it may be old. */
export const BOARD_OLD_AFTER_MS = 30 * 60_000;
/** Rows a section shows before "Show all". */
export const BOARD_FIRST_ROWS = 8;
/** The overview asks again this often while it is open. */
const ASK_AGAIN_MS = 60_000;

const STATE_WORD: Record<BoardRow["state"], string> = {
	ok: "OK",
	working: "Working",
	waiting: "Waiting",
	attention: "Needs attention",
};

const TURKISH_STATE: typeof STATE_WORD = {
	ok: "Tamam",
	working: "Çalışıyor",
	waiting: "Bekliyor",
	attention: "Bakılmalı",
};
type BoardContext = { lang: StatusBoard["lang"]; now: number };

const STATE_STYLE: Record<BoardRow["state"], string> = {
	ok: "border-border text-muted-foreground",
	working: "border-blue-500/50 text-blue-700 dark:text-blue-300",
	waiting: "border-amber-500/50 text-amber-700 dark:text-amber-300",
	attention: "border-destructive/60 text-destructive",
};

function orderedRows(rows: BoardRow[]): BoardRow[] {
	// Attention first, the rest in the program's own order. Stable: sort is in-place on a copy.
	return rows
		.map((row, index) => ({ row, index }))
		.sort((a, b) => {
			const wa = a.row.state === "attention" ? 0 : 1;
			const wb = b.row.state === "attention" ? 0 : 1;
			return wa - wb || a.index - b.index;
		})
		.map(({ row }) => row);
}

function Row({ row, lang, now }: { row: BoardRow } & BoardContext) {
	const body = (
		<>
			<span
				className={`mt-0.5 inline-block shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${STATE_STYLE[row.state]}`}
			>
				{(lang === "tr" ? TURKISH_STATE : STATE_WORD)[row.state]}
			</span>
			<span className="min-w-0 flex-1">
				<span className="block break-words">{row.title}</span>
				{row.detail && (
					<span className="mt-0.5 block break-words text-muted-foreground">{row.detail}</span>
				)}
				{row.since !== undefined && (
					<span className="mt-0.5 block text-muted-foreground text-xs tabular-nums">
						{lang === "tr"
							? formatRelative(row.since, now, lang) + " başladı"
							: "since " + formatRelative(row.since, now)}
					</span>
				)}
			</span>
		</>
	);
	return (
		<li className="flex items-start gap-2 px-3 py-2 text-sm">
			{row.href ? (
				<a
					href={row.href}
					target="_blank"
					rel="noreferrer"
					className="flex min-w-0 flex-1 items-start gap-2 rounded outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
				>
					{body}
				</a>
			) : (
				body
			)}
		</li>
	);
}

function Section({ section, lang, now }: { section: BoardSection } & BoardContext) {
	const [all, setAll] = useState(false);
	const rows = orderedRows(section.rows);
	const shown = all ? rows : rows.slice(0, BOARD_FIRST_ROWS);
	return (
		<div className="border-t first:border-t-0">
			<h4 className="px-3 pt-2 font-medium text-muted-foreground text-xs">{section.title}</h4>
			<ul className="divide-y divide-border/50">
				{shown.map((row, n) => (
					<Row key={`${row.title}-${row.since ?? n}`} row={row} lang={lang} now={now} />
				))}
			</ul>
			{rows.length > BOARD_FIRST_ROWS && (
				<div className="px-3 pb-2">
					<Button variant="ghost" size="sm" onClick={() => setAll(!all)}>
						{lang === "tr"
							? all
								? "Daha az göster"
								: "Tümünü göster (" + rows.length + ")"
							: all
								? "Show fewer"
								: `Show all ${rows.length}`}
					</Button>
				</div>
			)}
		</div>
	);
}

function Board({
	board,
	now,
	admin,
	workspace,
	onRemoved,
}: {
	board: StatusBoard;
	now: number;
	admin: boolean;
	workspace: string;
	onRemoved: () => void;
}) {
	const [removing, setRemoving] = useState(false);
	const old = now - board.asOf > BOARD_OLD_AFTER_MS;
	return (
		<div lang={board.lang} className="overflow-hidden rounded-lg border">
			<div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-3 py-2">
				<h3 className="min-w-0 flex-1 basis-40 break-words font-medium text-sm">{board.title}</h3>
				<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
					{formatRelative(board.asOf, now, board.lang)}
				</span>
				{admin && (
					<Button
						variant="ghost"
						size="sm"
						disabled={removing}
						onClick={async () => {
							setRemoving(true);
							try {
								await removeStatusBoard({ data: { workspace, key: board.key } });
								onRemoved();
							} finally {
								setRemoving(false);
							}
						}}
					>
						{board.lang === "tr" ? "Kaldır" : "Remove"}
					</Button>
				)}
			</div>
			{old && (
				<p className="border-t px-3 py-1.5 text-amber-700 text-xs dark:text-amber-300">
					{board.lang === "tr"
						? "Bu tablo eski olabilir: yarım saatten uzun süredir yeni bilgi gelmedi."
						: "This board may be old: nothing has posted it for over half an hour."}
				</p>
			)}
			<div>
				{board.sections.map((section) => (
					<Section
						key={`${section.title}-${section.rows.length}-${section.rows[0]?.title ?? "empty"}`}
						section={section}
						lang={board.lang}
						now={now}
					/>
				))}
			</div>
		</div>
	);
}

export function useStatusBoards(workspace: string) {
	const [boards, setBoards] = useState<StatusBoard[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [tick, setTick] = useState(0);
	useEffect(() => {
		let live = true;
		const ask = async () => {
			try {
				const answer = await getStatusBoards({ data: { workspace } });
				if (!live) return;
				setBoards(answer ?? []);
				setFailed(answer === null);
			} catch {
				if (live) setFailed(true);
			}
		};
		void ask();
		const timer = setInterval(() => void ask(), ASK_AGAIN_MS);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, [workspace, tick]);
	return {
		boards,
		failed,
		refresh: () => setTick((n) => n + 1),
	};
}

/** The boards, under "Needs you". Nothing at all while the workspace has none and none failed. */
export function StatusBoardsSection({
	workspace,
	admin,
	boards,
	failed,
	now,
	onChanged,
}: {
	workspace: string;
	admin: boolean;
	boards: StatusBoard[] | null;
	failed: boolean;
	now: number;
	onChanged: () => void;
}) {
	if (!boards?.length && !failed) return null;
	return (
		<section aria-label="Status boards" className="space-y-2">
			<h2 className="flex items-baseline gap-2 font-medium text-sm">
				Status boards
				{boards !== null && boards.length > 0 && (
					<span className="font-normal text-muted-foreground tabular-nums">{boards.length}</span>
				)}
			</h2>
			{failed && (
				<p className="rounded-lg border border-destructive/40 p-3 text-sm">
					The boards could not be read, so something may be missing here.
				</p>
			)}
			{boards !== null && boards.length > 0 && (
				<div className="space-y-3">
					{boards.map((board) => (
						<Board
							key={board.key}
							board={board}
							now={now}
							admin={admin}
							workspace={workspace}
							onRemoved={onChanged}
						/>
					))}
				</div>
			)}
		</section>
	);
}
