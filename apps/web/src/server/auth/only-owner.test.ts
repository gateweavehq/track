import { describe, expect, it } from "vitest";
import { onlyOwnerMessage } from "./only-owner";

// The only owner of a workspace cannot delete their account, and no page deletes a workspace:
// the refusal told them to "delete it first" with nowhere to go. Where the deployment has a
// privacy page, it now says whom to ask; a deployment without one says what it always said.

describe("the only owner's refusal", () => {
	it("names the privacy page as whom to ask, and no longer sends them to a button there is not", () => {
		const message = onlyOwnerMessage(["Alpha Works", "Beta Works"], "https://legal.test/privacy");
		expect(message).toContain("Alpha Works, Beta Works");
		expect(message).toContain("ask through https://legal.test/privacy");
		expect(message).not.toContain("or delete it");
	});

	it("keeps the words of a deployment without a privacy page", () => {
		expect(onlyOwnerMessage(["Alpha Works"], undefined)).toBe(
			"You are the only owner of Alpha Works. Make someone else an owner of each, or delete it, first.",
		);
	});
});
