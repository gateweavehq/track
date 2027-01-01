// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { KeyList } from "./source-keys";

afterEach(cleanup);

it("revokes a key only after the question is answered", async () => {
	const run = vi.fn(async () => true);
	render(<KeyList keys={[{ id: "key-1", start: "gwt_abc", sourceId: "source-1" }]} run={run} />);
	fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
	const question = await screen.findByRole("dialog", { name: "Revoke key gwt_abc…?" });
	expect(run).not.toHaveBeenCalled();
	fireEvent.click(within(question).getByRole("button", { name: "Revoke" }));
	expect(run).toHaveBeenCalledWith({ kind: "revokeKey", id: "source-1", keyId: "key-1" });
});
