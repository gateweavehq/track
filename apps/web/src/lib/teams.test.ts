import { describe, expect, it } from "vitest";
import { suggestKey } from "./teams";

describe("suggestKey", () => {
	it.each([
		["Platform Engineering", "PE"],
		["Design", "DES"],
		["Ürün", "URU"],
		["Ürün Geliştirme", "UG"],
		["Öğrenci İşleri", "OI"],
		["Équipe", "EQU"],
		["設計", ""],
	])("suggests a key for %j", (name, key) => {
		expect(suggestKey(name)).toBe(key);
	});
});
