import { afterEach, describe, expect, it } from "vitest";
import { MARK_LOCAL_COPY_LOADED, MARK_SERVER_CHECKED, markOnce } from "./timing";

afterEach(() => {
	performance.clearMarks();
});

describe("markOnce", () => {
	it("records each mark once per page load, keeping the first time", () => {
		markOnce(MARK_SERVER_CHECKED);
		const [first] = performance.getEntriesByName(MARK_SERVER_CHECKED);
		markOnce(MARK_SERVER_CHECKED);

		const marks = performance.getEntriesByName(MARK_SERVER_CHECKED);
		expect(marks).toHaveLength(1);
		expect(marks[0]?.startTime).toBe(first?.startTime);
	});

	it("keeps the server check and the local copy apart", () => {
		markOnce(MARK_SERVER_CHECKED);
		markOnce(MARK_LOCAL_COPY_LOADED);

		expect(performance.getEntriesByName(MARK_SERVER_CHECKED)).toHaveLength(1);
		expect(performance.getEntriesByName(MARK_LOCAL_COPY_LOADED)).toHaveLength(1);
	});
});
