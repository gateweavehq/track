import { describe, expect, it } from "vitest";
import { compareLabels, defaultLabelColor, findLabelByName, LABEL_COLORS } from "./labels";

describe("defaultLabelColor", () => {
	it("is deterministic for the same name", () => {
		expect(defaultLabelColor("bug")).toBe(defaultLabelColor("bug"));
	});

	it("folds case and trims whitespace before hashing", () => {
		expect(defaultLabelColor("  Bug  ")).toBe(defaultLabelColor("bug"));
		expect(defaultLabelColor("BUG")).toBe(defaultLabelColor("bug"));
	});

	it("always returns a color from the palette", () => {
		const palette: ReadonlySet<string> = new Set(LABEL_COLORS.map((color) => color.value));
		for (const name of ["bug", "feature", "urgent", "", "  ", "héllo", "a very long label name"]) {
			expect(palette.has(defaultLabelColor(name))).toBe(true);
		}
	});

	it("varies across distinct names", () => {
		const colors = new Set(
			["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"].map(defaultLabelColor),
		);
		expect(colors.size).toBeGreaterThan(1);
	});
});

describe("LABEL_COLORS", () => {
	it("has distinct names", () => {
		const names = LABEL_COLORS.map((color) => color.name);
		expect(new Set(names).size).toBe(names.length);
	});

	it("has distinct values", () => {
		const values = LABEL_COLORS.map((color) => color.value);
		expect(new Set(values).size).toBe(values.length);
	});
});

describe("findLabelByName", () => {
	const labels = [{ name: "Bug" }, { name: "Feature" }];

	it("finds a label ignoring case and surrounding whitespace", () => {
		expect(findLabelByName(labels, "bug")?.name).toBe("Bug");
		expect(findLabelByName(labels, "  FEATURE  ")?.name).toBe("Feature");
	});

	it("returns undefined for an absent name", () => {
		expect(findLabelByName(labels, "chore")).toBeUndefined();
		expect(findLabelByName(labels, "")).toBeUndefined();
	});
});

describe("compareLabels", () => {
	it("orders case-insensitively", () => {
		const sorted = [{ name: "banana" }, { name: "Apple" }, { name: "cherry" }].sort(compareLabels);
		expect(sorted.map((label) => label.name)).toEqual(["Apple", "banana", "cherry"]);
	});

	it("treats case variants as equal in ordering", () => {
		expect(compareLabels({ name: "Bug" }, { name: "bug" })).toBe(0);
	});
});

describe("findLabelByName without accents", () => {
	it("finds Çiçek typed as cicek, instead of offering a second one", () => {
		const labels = [{ name: "Çiçek" }, { name: "İzmir" }];
		expect(findLabelByName(labels, "cicek")?.name).toBe("Çiçek");
		expect(findLabelByName(labels, "izmir")?.name).toBe("İzmir");
		expect(findLabelByName(labels, "lale")).toBeUndefined();
	});
});

describe("findLabelByName keeps different names apart", () => {
	it("takes the exact name before one without its accents", () => {
		const labels = [{ name: "Résumé" }, { name: "Resume" }];
		expect(findLabelByName(labels, "resume")?.name).toBe("Resume");
		expect(findLabelByName(labels, "RÉSUMÉ")?.name).toBe("Résumé");
	});

	it("does not drop the marks that make another letter", () => {
		for (const [one, other] of [
			["ป่า", "ปา"],
			["バス", "ハス"],
			["край", "краи"],
		] as const) {
			expect(findLabelByName([{ name: one }], other)).toBeUndefined();
			expect(findLabelByName([{ name: one }], one)?.name).toBe(one);
		}
	});

	it("still folds the letters that have no accent to remove", () => {
		expect(findLabelByName([{ name: "Łódź Straße" }], "lodz strasse")?.name).toBe("Łódź Straße");
	});
});
