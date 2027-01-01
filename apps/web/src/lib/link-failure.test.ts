import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { confirmationLinkFailure } from "./link-failure";
import { homeSearch } from "./route-search";

describe("a confirmation link that failed", () => {
	it("is said on the home page, in our words only", () => {
		const search = v.parse(homeSearch, { error: "TOKEN_EXPIRED" });
		expect(confirmationLinkFailure(search.error, false)).toMatch(
			/expired or was already used.*new link/,
		);
		expect(confirmationLinkFailure("INVALID_TOKEN", true)).toMatch(/nothing more to do/);
		expect(confirmationLinkFailure("<b>made up</b>", false)).not.toContain("made up");
	});

	it("says nothing without a code, and drops a value that is not text", () => {
		expect(confirmationLinkFailure(undefined, false)).toBeNull();
		expect(v.parse(homeSearch, {})).toEqual({});
		expect(v.parse(homeSearch, { error: 5 }).error).toBeUndefined();
	});
});
