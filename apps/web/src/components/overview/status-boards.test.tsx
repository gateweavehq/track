import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { StatusBoardsSection } from "./status-boards";

vi.mock("#/lib/status-boards", () => ({ getStatusBoards: vi.fn(), removeStatusBoard: vi.fn() }));

const page = (
	boards: Parameters<typeof StatusBoardsSection>[0]["boards"],
	failed = false,
	now = 0,
) =>
	renderToStaticMarkup(
		<StatusBoardsSection
			workspace="w"
			admin={false}
			boards={boards}
			failed={failed}
			now={now}
			onChanged={() => {}}
		/>,
	);

it("shows nothing while the workspace has no board", () => {
	expect(page([])).toBe("");
	expect(page(null)).toBe("");
});

it("says so when the boards could not be read, and shows the ones there are", () => {
	expect(page([], true)).toContain("could not be read");
	expect(page([{ key: "a", title: "Nightly", asOf: 0, sections: [], updatedAt: 0 }])).toContain(
		"Nightly",
	);
});

it("localizes only the opted-in board and keeps the English default", () => {
	const board = {
		key: "a",
		title: "Board",
		asOf: 0,
		updatedAt: 0,
		sections: [
			{
				title: "Jobs",
				rows: Array.from({ length: 9 }, (_, i) => ({
					state: (["ok", "waiting", "attention", "working"] as const)[i % 4] ?? "ok",
					title: String(i),
					since: 0,
				})),
			},
		],
	};
	const tr = page([{ ...board, lang: "tr" }], false, 3600000);
	for (const word of [
		'lang="tr"',
		"Status boards",
		"Tamam",
		"Bekliyor",
		"Bakılmalı",
		"Çalışıyor",
		"1 saat önce",
		"Tümünü göster (9)",
		"Bu tablo eski olabilir",
	])
		expect(tr).toContain(word);
	expect(tr).not.toContain("since ");
	for (const b of [board, { ...board, lang: "en" as const }]) {
		const en = page([b], false, 3600000);
		for (const word of [
			"Waiting",
			"Needs attention",
			"Working",
			"Show all 9",
			"This board may be old",
			"1 hour ago",
		])
			expect(en).toContain(word);
	}
});
