import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { StatusBoardsSection } from "./status-boards";

vi.mock("#/lib/status-boards", () => ({ getStatusBoards: vi.fn(), removeStatusBoard: vi.fn() }));

const page = (boards: Parameters<typeof StatusBoardsSection>[0]["boards"], failed = false) =>
	renderToStaticMarkup(
		<StatusBoardsSection
			workspace="w"
			admin={false}
			boards={boards}
			failed={failed}
			now={0}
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
