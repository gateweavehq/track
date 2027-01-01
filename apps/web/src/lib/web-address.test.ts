import { describe, expect, it } from "vitest";
import { holdsWebAddress, NAME_HOLDS_ADDRESS } from "./web-address";

describe("NAME_HOLDS_ADDRESS", () => {
	it("says how to keep a name that only looks like an address", () => {
		expect(holdsWebAddress("Dr.Mehmet Öz")).toBe(true);
		expect(holdsWebAddress("Dr. Mehmet Öz")).toBe(false);
		expect(NAME_HOLDS_ADDRESS).toMatch(/space after the dot/i);
	});
});
