import * as v from "valibot";
import { expect, it, vi } from "vitest";
import { rejectArrays } from "../lib/server-input";
import { workspaceId } from "./backup";

vi.mock("cloudflare:workers", () => ({
	env: {},
	DurableObject: class {},
	WorkerEntrypoint: class {},
}));

import { madeFor, stored } from "./connect";
import { start } from "./flows-pilot";
import { installationsResponse } from "./github-app";
import { submission } from "./intake-form";
import { machineRowsSchema } from "./mcp/machine";

function valueOf(result: { value: unknown } | { issues: readonly unknown[] }) {
	if (!("value" in result)) throw new Error("Expected a valid input");
	return result.value;
}

it("reads legacy agent offers but requires state and a key for sources", async () => {
	const agent = { workspaceId: "w", agentId: "a" };
	expect(valueOf(await madeFor["~standard"].validate({ ...agent, extra: true }))).toEqual({
		...agent,
		kind: "agent",
	});
	const source = { workspaceId: "w", kind: "source", sourceId: "s", state: "ready" };
	expect((await madeFor["~standard"].validate(source)).issues).toBeDefined();
	expect((await madeFor["~standard"].validate({ ...source, keyId: "k" })).issues).toBeUndefined();
	const saved = { v: 1, challenge: "a".repeat(43), iv: "", ct: "" };
	expect(valueOf(await stored["~standard"].validate(saved))).toEqual({ ...saved, kind: "agent" });
});
it("requires a strict approval with a valid UUID and lowercase digest", async () => {
	const base = {
		workspace: "w",
		issueId: "i",
		decision: "approve",
		revision: "a".repeat(64),
		approvalId: "12345678-1234-4123-a123-123456789012",
	};
	for (const approvalId of [
		base.approvalId,
		"00000000-0000-0000-0000-000000000000",
		"ffffffff-ffff-ffff-ffff-ffffffffffff",
	])
		expect((await start["~standard"].validate({ ...base, approvalId })).issues).toBeUndefined();
	for (const patch of [
		{ extra: 1 },
		{ approvalId: base.approvalId.replace("4123", "9123") },
		{ revision: "A".repeat(64) },
	])
		expect((await start["~standard"].validate({ ...base, ...patch })).issues).toBeDefined();
});
it("trims intake titles, accepts blank email and keeps form errors", async () => {
	const form = { title: " Hello ", description: "", email: "" };
	expect(valueOf(await submission["~standard"].validate(form))).toEqual({
		...form,
		title: "Hello",
	});
	for (const [patch, message] of [
		[{ title: " " }, "Give the request a title."],
		[{ email: "a@b" }, "Check the email address."],
		[{ description: "d".repeat(20001) }, "Shorten the description."],
	] as const)
		expect(
			(await submission["~standard"].validate({ ...form, ...patch })).issues?.[0]?.message,
		).toBe(message);
});
it("distinguishes a missing GitHub account from null and rejects unsafe ids", async () => {
	for (const row of [{ id: 1 }, { id: 2 ** 53, account: null }])
		expect(
			(await installationsResponse["~standard"].validate({ installations: [row] })).issues,
		).toBeDefined();
	expect(
		(
			await installationsResponse["~standard"].validate({
				installations: [{ id: 1, account: null }],
			})
		).issues,
	).toBeUndefined();
});
it("requires a jurisdiction column even when its value is null", async () => {
	const row = { workspaceId: "w", slug: "s", name: "N" };
	expect((await machineRowsSchema["~standard"].validate([row])).issues).toBeDefined();
	expect(
		(await machineRowsSchema["~standard"].validate([{ ...row, jurisdiction: null }])).issues,
	).toBeUndefined();
});

it("counts backup names, form fields and release identifiers by code point", () => {
	const id = "😀".repeat(200);
	expect(v.is(workspaceId, id)).toBe(true);
	expect(v.is(workspaceId, id + "😀")).toBe(false);
	const form = { title: "😀".repeat(512), description: "😀".repeat(20000), email: "" };
	expect(v.is(submission, form)).toBe(true);
	for (const key of ["title", "description"] as const)
		expect(v.is(submission, { ...form, [key]: form[key] + "😀" })).toBe(false);
	const approval = {
		workspace: "😀".repeat(100),
		issueId: "😀".repeat(64),
		decision: "approve",
		revision: "a".repeat(64),
		approvalId: "12345678-1234-4123-a123-123456789012",
	};
	expect(v.is(start, approval)).toBe(true);
	for (const key of ["workspace", "issueId"] as const)
		expect(v.is(start, { ...approval, [key]: approval[key] + "😀" })).toBe(false);
});
it("refuses arrays before optional fields or unknown keys can hide them", () => {
	const entries = { key: v.optional(v.string()) };
	for (const schema of [
		v.object(entries),
		v.looseObject(entries),
		v.strictObject(entries),
		v.partial(v.object({ key: v.string() })),
	]) {
		const checked = rejectArrays(schema);
		expect(v.is(checked, {})).toBe(true);
		expect(v.is(checked, { key: "ok" })).toBe(true);
		for (const input of [[], [1], Object.assign([], { key: "ok" }), null])
			expect(v.is(checked, input)).toBe(false);
	}
	expect(v.is(machineRowsSchema, [])).toBe(true);
	expect(v.is(machineRowsSchema, [[]])).toBe(false);
});
