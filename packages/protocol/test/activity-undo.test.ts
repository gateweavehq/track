import { expect, it } from "vitest";
import { mutationSchema, PROTOCOL_VERSION } from "../src";

it("protocol 33 accepts only the activity and issue IDs for undo", () => {
	expect(PROTOCOL_VERSION).toBe(33);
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
