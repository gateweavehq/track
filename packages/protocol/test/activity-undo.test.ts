import { expect, it } from "vitest";
import { mutationSchema, PROTOCOL_VERSION } from "../src";

// The shape a protocol 35 client stored must still parse when it resends after upgrading.
it("protocol 35 accepts only the activity and issue IDs for undo", () => {
	expect(PROTOCOL_VERSION).toBe(36);
	const mutation = { name: "activity.undo", args: { activityId: "activity", issueId: "issue" } };
	expect(mutationSchema.parse(mutation)).toEqual(mutation);
	for (const extra of [
		{ estimate: null },
		{ timestamp: 1 },
		{ stamp: { version: 1, clientId: "client" } },
	]) {
		expect(
			mutationSchema.safeParse({ ...mutation, args: { ...mutation.args, ...extra } }).success,
		).toBe(false);
	}
});

it("bounds distinct batch undo IDs and rejects public restoration values", () => {
	const args = { issueId: "issue", activityIds: ["one", "two"] };
	expect(mutationSchema.safeParse({ name: "activity.undoBatch", args }).success).toBe(true);
	for (const activityIds of [
		["one"],
		["one", "one"],
		Array.from({ length: 21 }, (_, i) => `${i}`),
	]) {
		expect(
			mutationSchema.safeParse({ name: "activity.undoBatch", args: { ...args, activityIds } })
				.success,
		).toBe(false);
	}
	expect(
		mutationSchema.safeParse({ name: "activity.undoBatch", args: { ...args, priority: 1 } })
			.success,
	).toBe(false);
});
