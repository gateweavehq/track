import * as v from "valibot";
import { expect, it } from "vitest";
import { mutationSchema, PROTOCOL_VERSION } from "../src";

// The shape a protocol 35 client stored must still parse when it resends after upgrading.
it("protocol 35 accepts only the activity and issue IDs for undo", () => {
	expect(PROTOCOL_VERSION).toBe(38);
	const mutation = { name: "activity.undo", args: { activityId: "activity", issueId: "issue" } };
	expect(v.parse(mutationSchema, mutation)).toEqual(mutation);
	for (const extra of [
		{ estimate: null },
		{ timestamp: 1 },
		{ stamp: { version: 1, clientId: "client" } },
	]) {
		expect(
			v.safeParse(mutationSchema, { ...mutation, args: { ...mutation.args, ...extra } }).success,
		).toBe(false);
	}
});

it("bounds distinct batch undo IDs and rejects public restoration values", () => {
	const args = { issueId: "issue", activityIds: ["one", "two"] };
	expect(v.safeParse(mutationSchema, { name: "activity.undoBatch", args }).success).toBe(true);
	for (const activityIds of [
		["one"],
		["one", "one"],
		Array.from({ length: 21 }, (_, i) => `${i}`),
	]) {
		expect(
			v.safeParse(mutationSchema, { name: "activity.undoBatch", args: { ...args, activityIds } })
				.success,
		).toBe(false);
	}
	expect(
		v.safeParse(mutationSchema, { name: "activity.undoBatch", args: { ...args, priority: 1 } })
			.success,
	).toBe(false);
});
