import type { Rule } from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import {
	describeAction,
	describeCondition,
	describeRule,
	describeTrigger,
	type RuleNames,
} from "./rules";

const names: RuleNames = {
	teams: [
		{
			id: "team-1",
			key: "ENG",
			name: "Engineering",
		} as RuleNames["teams"][number],
	],
	statuses: [
		{
			id: "team-1/triage",
			teamId: "team-1",
			key: "triage",
			name: "Triage",
		} as RuleNames["statuses"][number],
	],
	labels: [{ id: "bug", name: "Bug", color: "#e5484d" } as RuleNames["labels"][number]],
	members: new Map([["user-coder", { id: "user-coder", name: "Coder" } as never]]),
	templates: [{ id: "tpl", name: "Investigate" } as RuleNames["templates"][number]],
	cycles: new Map([["cyc", { name: null, number: 3 } as never]]),
};

describe("describeRule", () => {
	it("reads a trigger like a sentence", () => {
		expect(describeTrigger({ kind: "issue.created" })).toBe("When an issue is created");
		expect(describeTrigger({ kind: "issue.updated", fields: [] })).toBe("When an issue changes");
		expect(describeTrigger({ kind: "issue.updated", fields: ["priority", "assignee"] })).toBe(
			"When priority, assignee of an issue changes",
		);
		expect(describeTrigger({ kind: "comment.created" })).toBe("When someone comments");
	});

	it("names what conditions check, falling back when what they named is gone", () => {
		expect(describeCondition({ kind: "status", is: "triage" }, names)).toBe("status is Triage");
		expect(describeCondition({ kind: "status", is: "gone" }, names)).toBe("status is gone");
		expect(describeCondition({ kind: "priority", is: 1 }, names)).toBe("priority is Urgent");
		expect(describeCondition({ kind: "assignee", is: null }, names)).toBe(
			"the issue is unassigned",
		);
		expect(describeCondition({ kind: "assignee", is: "user-coder" }, names)).toBe(
			"assignee is Coder",
		);
		expect(describeCondition({ kind: "assignee", is: "user-removed" }, names)).toBe(
			"assignee is someone since removed",
		);
		expect(describeCondition({ kind: "team", is: "team-1" }, names)).toBe("team is ENG");
		expect(describeCondition({ kind: "label", has: "bug" }, names)).toBe("it has the label Bug");
		expect(describeCondition({ kind: "text", contains: "security" }, names)).toBe(
			"its text contains “security”",
		);
		expect(describeCondition({ kind: "actor", is: "user-coder" }, names)).toBe("Coder did it");
		expect(describeCondition({ kind: "actorRole", is: "agent" }, names)).toBe(
			"whoever did it is an agent",
		);
		expect(describeCondition({ kind: "actorRole", is: "member" }, names)).toBe(
			"whoever did it is a member",
		);
	});

	it("names what actions do", () => {
		expect(describeAction({ kind: "setStatus", status: "triage" }, names)).toBe(
			"set its status to Triage",
		);
		expect(describeAction({ kind: "setPriority", priority: 1 }, names)).toBe(
			"set its priority to Urgent",
		);
		expect(describeAction({ kind: "assign", memberId: "user-coder" }, names)).toBe(
			"assign it to Coder",
		);
		expect(describeAction({ kind: "assign", memberId: null }, names)).toBe("unassign it");
		expect(describeAction({ kind: "addLabel", labelId: "bug" }, names)).toBe("add the label Bug");
		expect(describeAction({ kind: "moveToCycle", cycleId: "cyc" }, names)).toBe(
			"move it to Cycle 3",
		);
		expect(describeAction({ kind: "moveToCycle", cycleId: null }, names)).toBe(
			"take it out of its cycle",
		);
		expect(
			describeAction({ kind: "createLinkedIssue", templateId: "tpl", relation: "related" }, names),
		).toBe("create a linked issue from the template Investigate");
	});

	it("joins a whole rule into one line", () => {
		const rule = {
			trigger: { kind: "issue.created" },
			conditions: [{ kind: "label", has: "bug" }],
			actions: [{ kind: "assign", memberId: "user-coder" }],
		} as Rule;
		expect(describeRule(rule, names)).toBe(
			"When an issue is created, if it has the label Bug: assign it to Coder.",
		);
		const unconditional = { ...rule, conditions: [] };
		expect(describeRule(unconditional, names)).toBe(
			"When an issue is created: assign it to Coder.",
		);
	});
});
