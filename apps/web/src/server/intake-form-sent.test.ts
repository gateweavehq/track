import { describe, expect, it } from "vitest";
import { requestSentText } from "./intake-form-sent";

// "Request sent" said nothing of what follows: no copy comes, and a request without an address
// can never be answered. The page now says both, without promising a time.

describe("the request form's confirmation", () => {
	it("says no copy is emailed and where an answer goes", () => {
		const text = requestSentText("Support", "Acme", true);
		expect(text).toContain("Your request is with Support at Acme");
		expect(text).toContain("No copy is emailed to you");
		expect(text).toContain("goes to the address you gave");
	});

	it("says that without an address nobody can answer", () => {
		expect(requestSentText("Support", "Acme", false)).toContain(
			"You left no email address, so they cannot answer you or tell you what they decide.",
		);
	});
});
