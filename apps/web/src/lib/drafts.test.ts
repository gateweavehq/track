// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { draftNames, forgetDrafts, readDraft, restoreDraft, writeDraft } from "./drafts";

afterEach(() => {
	vi.restoreAllMocks();
	forgetDrafts();
});

it("keeps text that was put back where storage is blocked, until it is sent or the person signs out", () => {
	vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
		throw new Error("blocked");
	});
	restoreDraft("u1", "new:i1", "Not sent");
	expect(readDraft("u1", "new:i1")).toBe("Not sent");
	expect(draftNames("u1", "new:")).toEqual(["new:i1"]);
	expect(readDraft("u2", "new:i1")).toBeUndefined();
	writeDraft("u1", "new:i1", "");
	expect(readDraft("u1", "new:i1")).toBeUndefined();
	restoreDraft("u1", "new:i1", "Not sent");
	forgetDrafts();
	expect(readDraft("u1", "new:i1")).toBeUndefined();
});
