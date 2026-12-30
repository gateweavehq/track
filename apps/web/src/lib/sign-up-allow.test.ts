import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { allowEntry, allowNote, isDomainEntry, MAX_ALLOW_NOTE } from "./sign-up-allow";

describe("allowEntry", () => {
	it("keeps an address trimmed and lowercased", () => {
		expect(v.parse(allowEntry, "  Ada@Example.COM ")).toBe("ada@example.com");
	});

	it("keeps a domain with its @, trimmed and lowercased", () => {
		expect(v.parse(allowEntry, " @Example.com ")).toBe("@example.com");
		expect(isDomainEntry("@example.com")).toBe(true);
		expect(isDomainEntry("ada@example.com")).toBe(false);
	});

	it.each(["a@xn--mnchen-3ya.de", "a@b--c.de", "a@b-.de", "a'b@c.de", "'a@b.de"])(
		"takes %j, as Zod does",
		(entry) => {
			expect(v.safeParse(allowEntry, entry).success).toBe(true);
		},
	);

	it("takes a domain in punycode, as Zod does", () => {
		expect(v.safeParse(allowEntry, "@xn--mnchen-3ya.de").success).toBe(true);
	});

	it.each([
		"",
		"@",
		"ada",
		"@localhost",
		"@example",
		"ada@example",
		"@sub..example.com",
		"@-example.com",
		"@example.com/path",
		"@ada@example.com",
		"ada@@example.com",
		"two words@example.com",
		"@exa mple.com",
		`@${"a".repeat(250)}.com`,
	])("refuses %j", (entry) => {
		expect(v.safeParse(allowEntry, entry).success).toBe(false);
	});
});

describe("allowNote", () => {
	it("trims, and takes an empty note as none", () => {
		expect(v.parse(allowNote, "  from the waitlist ")).toBe("from the waitlist");
		expect(v.parse(allowNote, "   ")).toBeNull();
	});

	it("takes at most 200 characters", () => {
		expect(v.safeParse(allowNote, "x".repeat(MAX_ALLOW_NOTE)).success).toBe(true);
		expect(v.safeParse(allowNote, "x".repeat(MAX_ALLOW_NOTE + 1)).success).toBe(false);
	});
});
