import * as v from "valibot";
import { expect, it } from "vitest";
import { boardPost } from "../src";

it("keeps the language optional and accepts only English and Turkish", () => {
	const post = { title: "Builds", asOf: 0, sections: [] };
	expect(v.parse(boardPost, post)).toEqual(post);
	for (const lang of ["en", "tr"]) {
		expect(v.parse(boardPost, { ...post, lang })).toEqual({ ...post, lang });
	}
	for (const lang of ["", "TR", "fr", null, 1]) {
		expect(v.safeParse(boardPost, { ...post, lang }).success).toBe(false);
	}
});
