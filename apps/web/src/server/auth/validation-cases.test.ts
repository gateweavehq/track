import { expect, it } from "vitest";
import { parseSender } from "../email/mailer";
import { validName, validRename } from "./account-changes";
import { agentKeyExpiry, agentName, MAX_AGENT_KEY_EXPIRY } from "./agents";
import { consentBody } from "./external-consent";

it("trims display names before checking the limit and rejects additional rename fields", () => {
	const name = "😀".repeat(100);
	expect(validName(" " + name + " ")).toBe(name);
	expect(validRename({ name: " Ada " })).toStrictEqual({ name: "Ada" });
	for (const input of [{ name: " " }, { name: name + "x" }, { name, image: "extra" }, null, []])
		expect(() => validRename(input)).toThrow();
});
it("keeps the expiry messages for dates outside the allowed window", async () => {
	const schema = agentKeyExpiry["~standard"];
	for (const [input, message] of [
		[1, "The expiry must be in the future"],
		[MAX_AGENT_KEY_EXPIRY + 1, "The expiry must be a representable date"],
	] as const) {
		const result = await schema.validate(input);
		expect(result.issues?.[0]?.message).toBe(message);
	}
});
it("keeps sender address grammar and optional display name", () => {
	expect(parseSender(' "Ada" <a+b@example.test> ')).toEqual({
		name: "Ada",
		email: "a+b@example.test",
	});
	expect(parseSender(" a@example.test ")).toBe("a@example.test");
	for (const bad of [
		"a..b@example.test",
		"a@example",
		"a@example.x",
		"a@-example.test",
		"a.@example.test",
	])
		expect(parseSender(bad)).toBeUndefined();
});

it("counts each emoji once in agent names and signed consent fields", async () => {
	const name = "😀".repeat(80);
	expect((await agentName["~standard"].validate(name)).issues).toBeUndefined();
	expect((await agentName["~standard"].validate(name + "😀")).issues).toBeDefined();
	const data = { workspaceId: "😀".repeat(128), oauth_query: "😀".repeat(16384) };
	expect((await consentBody["~standard"].validate(data)).issues).toBeUndefined();
	for (const key of ["workspaceId", "oauth_query"] as const) {
		const bad = { ...data, [key]: data[key] + "😀" };
		const result = await consentBody["~standard"].validate(bad);
		expect(result.issues).toBeDefined();
		expect(JSON.stringify(result.issues)).not.toContain("😀");
	}
});
