import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { valibot } from "./validate";

function refusal(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("The input was taken");
}

describe("a server function's validator", () => {
	it("does not repeat a refused value", () => {
		const validate = valibot(v.object({ url: v.pipe(v.string(), v.url()) }));
		const refused = refusal(() => validate({ url: "not-a-url-but-private" }));
		expect(refused).not.toContain("private");
		expect(JSON.parse(refused)).toEqual([
			{ code: "invalid_format", path: ["url"], message: "Invalid URL" },
		]);
	});

	it("keeps a message we wrote", () => {
		const validate = valibot(v.pipe(v.string(), v.minLength(2, "Use two letters")));
		expect(JSON.parse(refusal(() => validate("a")))).toEqual([
			{ code: "too_small", path: [], message: "Use two letters" },
		]);
	});
});
