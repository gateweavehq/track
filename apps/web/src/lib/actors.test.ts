import { ruleActorId } from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import { actorName } from "./actors";

const members = new Map([["user-alice", { name: "Alice" }]]);
const rules = new Map([["rule-1", { name: "Triage bugs" }]]);

describe("actorName", () => {
	it("names members, system actors and rules", () => {
		expect(actorName("user-alice", members)).toBe("Alice");
		expect(actorName("system", members)).toBe("Track");
		expect(actorName("user-gone", members)).toBe("Someone");
		expect(actorName("github", members)).toBe("GitHub");
		// A rule acting reads as itself, not as "Someone", and a deleted rule degrades gracefully.
		expect(actorName(ruleActorId("rule-1"), members, rules)).toBe("Rule Triage bugs");
		expect(actorName(ruleActorId("gone"), members, rules)).toBe("A rule");
		expect(actorName(ruleActorId("rule-1"), members)).toBe("A rule");
	});
});
