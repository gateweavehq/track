import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { agentKeyExpired, agentKeyExpiry, MAX_AGENT_KEY_EXPIRY } from "./agents";

describe("agent key expiry input", () => {
	it("accepts a finite representable future timestamp", () => {
		expect(v.safeParse(agentKeyExpiry, Date.now() + 1000).success).toBe(true);
		expect(v.safeParse(agentKeyExpiry, MAX_AGENT_KEY_EXPIRY).success).toBe(true);
	});

	it("refuses values a Date cannot represent, or one not in the future", () => {
		for (const value of [
			MAX_AGENT_KEY_EXPIRY + 1,
			Number.MAX_SAFE_INTEGER,
			Number.POSITIVE_INFINITY,
			Number.NEGATIVE_INFINITY,
			Number.NaN,
			1.5,
			Date.now() - 1,
		]) {
			expect(v.safeParse(agentKeyExpiry, value).success).toBe(false);
		}
	});
});

describe("agentKeyExpired", () => {
	it("fails closed for an invalid non-null stored expiry", () => {
		expect(agentKeyExpired(new Date(Number.NaN))).toBe(true);
		expect(agentKeyExpired(new Date(MAX_AGENT_KEY_EXPIRY + 1))).toBe(true);
	});

	it("refuses only a valid expiry whose time has come", () => {
		const now = 1_800_000_000_000;
		expect(agentKeyExpired(null, now)).toBe(false);
		expect(agentKeyExpired(new Date(now + 1), now)).toBe(false);
		expect(agentKeyExpired(new Date(now), now)).toBe(true);
		expect(agentKeyExpired(new Date(now - 1), now)).toBe(true);
	});
});
