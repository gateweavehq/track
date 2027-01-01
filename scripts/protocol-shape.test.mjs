import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	normalize,
	PROTOCOL_DIR,
	protocolShape,
	readStoredShape,
	shapeChanges,
	shapeProblems,
	withoutComments,
	writeProblem,
} from "./protocol-shape.mjs";

// An open page keeps a cache in the protocol's shapes. A change to them without a higher
// PROTOCOL_VERSION let a page from before read the new shape wrong, and nothing said so.

const root = fileURLToPath(new URL("..", import.meta.url));
const VERSION = Number(
	/PROTOCOL_VERSION = (\d+);/.exec(
		readFileSync(join(root, PROTOCOL_DIR, "messages.ts"), "utf8"),
	)[1],
);

/** A copy of the protocol folder, with `edit(path, text)` to change one of its files. */
function copy(t) {
	const dir = mkdtempSync(join(tmpdir(), "protocol-shape-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	cpSync(join(root, PROTOCOL_DIR), join(dir, PROTOCOL_DIR), { recursive: true });
	const edit = (file, from, to) => {
		const path = join(dir, PROTOCOL_DIR, file);
		const text = readFileSync(path, "utf8");
		assert.ok(text.includes(from), `${file} has ${JSON.stringify(from)}`);
		writeFileSync(path, text.replace(from, to));
	};
	return { dir, edit };
}

test("the stored picture is the protocol as it is", () => {
	assert.deepEqual(shapeProblems(readStoredShape(root), protocolShape(root), VERSION), []);
});

test("a new field on an entity without a higher version fails, naming it and what to do", (t) => {
	const { dir, edit } = copy(t);
	edit(
		"domain.ts",
		"export interface Issue {\n\tid: string;",
		"export interface Issue {\n\tid: string;\n\tcolour: string;",
	);
	const problems = shapeProblems(readStoredShape(root), protocolShape(dir), VERSION);
	assert.equal(problems.length, 1);
	assert.match(problems[0], /domain\.ts:Issue/);
	assert.match(problems[0], /Raise PROTOCOL_VERSION/);
	assert.match(problems[0], /--write-shape/);
});

test("a changed message or a tighter schema for what comes in fails too", (t) => {
	const { dir, edit } = copy(t);
	edit("messages.ts", '| { type: "reset" }', '| { type: "reset"; reason: string }');
	assert.match(
		shapeProblems(readStoredShape(root), protocolShape(dir), VERSION)[0],
		/messages\.ts:ServerMessage/,
	);

	const other = copy(t);
	other.edit(
		"valibot/messages.ts",
		"const id = v.pipe(v.string(), minChars(1), maxChars(64));",
		"const id = v.pipe(v.string(), minChars(1), maxChars(32));",
	);
	assert.match(
		shapeProblems(readStoredShape(root), protocolShape(other.dir), VERSION)[0],
		/valibot\/messages\.ts:id/,
	);
});

test("comments, formatting, function bodies and what is not synced change nothing", (t) => {
	const { dir, edit } = copy(t);
	edit(
		"domain.ts",
		"export interface Issue {\n\tid: string;",
		"export interface Issue {\n\t/** Its id. */\n\tid:   string;",
	);
	edit("domain.ts", 'return role === "agent";', 'return role === "agent" || false;');
	edit(
		"webhooks.ts",
		"export interface Webhook {\n\tid: string;",
		"export interface Webhook {\n\tid: string;\n\tnote: string;",
	);
	assert.deepEqual(shapeProblems(readStoredShape(root), protocolShape(dir), VERSION), []);
});

test("a higher version asks for a new picture, and passes with one", () => {
	const stored = readStoredShape(root);
	const shape = protocolShape(root);
	assert.match(shapeProblems(stored, shape, VERSION + 1)[0], new RegExp(`written for ${VERSION}`));
	assert.deepEqual(shapeProblems({ version: VERSION + 1, shape }, shape, VERSION + 1), []);
	assert.match(shapeProblems(null, shape, VERSION)[0], /is missing/);
});

test("a changed length or pattern that a schema uses is a changed shape", (t) => {
	const pattern = copy(t);
	pattern.edit("statuses.ts", "{0,31}", "{0,15}");
	assert.match(
		shapeChanges(protocolShape(root), protocolShape(pattern.dir)).join(" "),
		/STATUS_KEY_PATTERN/,
	);

	const size = copy(t);
	size.edit("messages.ts", "ARCHIVE_PAGE_SIZE = 200", "ARCHIVE_PAGE_SIZE = 100");
	assert.match(
		shapeChanges(protocolShape(root), protocolShape(size.dir)).join(" "),
		/ARCHIVE_PAGE_SIZE/,
	);
});

test("spaces in a string or a pattern count, spaces around it do not", (t) => {
	const { dir, edit } = copy(t);
	edit("messages.ts", '| { type: "reset" }', '| { type: " reset " }');
	assert.deepEqual(shapeChanges(protocolShape(root), protocolShape(dir)), [
		"messages.ts:ServerMessage",
	]);
	assert.equal(normalize('type A =\n\t| "a b"\n\t| "c";'), 'type A=|"a b"|"c"');
	assert.notEqual(normalize("const P = /a b/;"), normalize("const P = /ab/;"));
	assert.equal(
		withoutComments("const P = /^https?:\\/\\//; // why\nconst n = a / b; /* c */").trim(),
		"const P = /^https?:\\/\\//; \nconst n = a / b;",
	);
});

test("a changed shape is not stored while the version has not gone up", () => {
	const stored = { version: 7, shape: { "messages.ts:A": "type A=1" } };
	const changed = { "messages.ts:A": "type A=2" };
	assert.match(writeProblem(stored, changed, 7), /messages\.ts:A.*still 7/);
	assert.equal(writeProblem(stored, changed, 8), null);
	assert.equal(writeProblem(stored, stored.shape, 7), null);
	assert.equal(writeProblem(null, changed, 7), null);
});
