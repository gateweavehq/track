import { expect, it } from "vitest";
import { labelKeywordsFilter } from "./command-filter";

it("never matches the internal id the item carries", () => {
	// cmdk's own scorer matched letters of the random id, so "bo" listed people named nothing like it.
	expect(labelKeywordsFilter("x1Bo9qrz", "bo", ["Ann Lee"])).toBe(0);
	expect(labelKeywordsFilter("user_4f8c2a", "bo", ["Bo Karlsson"])).toBe(1);
});

it("finds accented names typed without accents", () => {
	expect(labelKeywordsFilter("label_9z", "cicek", ["Çiçek"])).toBe(1);
	expect(labelKeywordsFilter("label_9z", "izmir", ["İzmir"])).toBe(1);
	expect(labelKeywordsFilter("label_9z", "lale", ["Çiçek"])).toBe(0);
});

it("ranks a word start before the middle of a word", () => {
	expect(labelKeywordsFilter("u1", "stra", ["Straße repairs"])).toBe(1);
	expect(labelKeywordsFilter("u1", "strasse", ["Hauptstrasse"])).toBe(0.5);
	expect(labelKeywordsFilter("u1", "rasse", ["Hauptstrasse"])).toBe(0.5);
	expect(labelKeywordsFilter("u1", "xyz", ["Hauptstrasse"])).toBe(0);
});

it("shows everything for an empty search", () => {
	expect(labelKeywordsFilter("u1", "", ["anything"])).toBe(1);
});
