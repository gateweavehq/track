import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

// reset-without-email.test.ts proves the whole reset flow in workerd. This small process test is
// what Windows CI needs from it: the guide's shell line still hashes the same in the Bash on PATH.
const guide = readFileSync(new URL("../../../docs/self-hosting.md", import.meta.url), "utf8");

test("runs the reset guide's hash line in Bash", () => {
	const line = /^(HASH=.+)$/m.exec(guide)?.[1];
	assert.ok(line, "docs/self-hosting.md has no HASH line");
	const token = "a-token-as-openssl-would-make-it";
	const script = `TOKEN=$1\n${line}\nprintf %s "$HASH"`;
	const hashed = execFileSync("bash", ["-c", script, "bash", token], { encoding: "utf8" });
	const expected = createHash("sha256").update(`reset-password:${token}`).digest("base64url");
	assert.equal(hashed, expected);
});
