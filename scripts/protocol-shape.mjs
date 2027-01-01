// The shape of what the sync protocol carries, as a picture that can be stored and compared.
//
// Open pages keep a cache written in the protocol's shapes and read what the server sends in them.
// A change to those shapes without a higher PROTOCOL_VERSION lets a page from before keep its old
// cache and read the new shape wrong, without a word. check-migrations.mjs compares this picture
// with the one stored in packages/protocol/shape.json.
//
// The picture starts from the declarations in the message files and follows every name they use:
// entity types, the constants their unions come from (`as const`) and Valibot schemas. Comments,
// formatting and function bodies are not part of it, so only a change to a shape changes it.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export const PROTOCOL_DIR = "packages/protocol/src";
export const SHAPE_FILE = "packages/protocol/shape.json";
/** Where the picture starts: what goes over the socket. */
const ROOT_FILES = ["messages.ts", "messages-schema.ts", "valibot/messages.ts"];

/** The source with its comments removed; strings, template literals and their contents stay. */
export function withoutComments(source) {
	let out = "";
	let i = 0;
	while (i < source.length) {
		const char = source[i];
		const next = source[i + 1];
		if (char === "/" && next === "/") {
			while (i < source.length && source[i] !== "\n") i++;
		} else if (char === "/" && next === "*") {
			const end = source.indexOf("*/", i + 2);
			i = end === -1 ? source.length : end + 2;
			out += " ";
		} else if (char === '"' || char === "'" || char === "`") {
			let j = i + 1;
			while (j < source.length && source[j] !== char) j += source[j] === "\\" ? 2 : 1;
			out += source.slice(i, j + 1);
			i = j + 1;
		} else {
			out += char;
			i++;
		}
	}
	return out;
}

const STATEMENT_START =
	/^(?:export\s+)?(?:declare\s+)?(?:import|export|interface|type|const|let|var|function|async|class|enum|abstract)\b/;

/** The top-level statements of a file without comments, each as its source text. */
function statements(source) {
	const lines = source.split("\n");
	const found = [];
	let depth = 0;
	let current = [];
	for (const line of lines) {
		if (depth === 0 && STATEMENT_START.test(line) && current.length > 0) {
			found.push(current.join("\n"));
			current = [];
		}
		current.push(line);
		for (const char of line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "")) {
			if (char === "{" || char === "(" || char === "[") depth++;
			else if (char === "}" || char === ")" || char === "]") depth--;
		}
	}
	if (current.length > 0) found.push(current.join("\n"));
	return found;
}

/** One line for a declaration, the same whatever its formatting. */
export function normalize(text) {
	return text
		.replace(/\s+/g, " ")
		.replace(/ ?([^\w$ ]) ?/g, "$1")
		.replace(/,([}\])>])/g, "$1")
		.replace(/;}/g, "}")
		.replace(/;$/, "")
		.trim();
}

const TYPE = /^(?:export\s+)?(?:declare\s+)?(?:interface|type)\s+([\w$]+)/;
/** Constants a type is made from (`as const`), and Valibot schemas. */
const CONSTANT =
	/^(?:export\s+)?const\s+([\w$]+)(?:\s*:[^=]+)?\s*=\s*(?:[[{][\s\S]*\bas const\b|v\.)/;
/** In the Valibot folder every constant is a schema or a part of one, however it is wrapped. */
const SCHEMA_CONSTANT = /^(?:export\s+)?const\s+([\w$]+)/;

/** Every shape declaration in the protocol folder, by name: `file:Name` to its normalized text. */
export function declarations(root) {
	const dir = join(root, PROTOCOL_DIR);
	const found = new Map();
	const walk = (folder) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
				const file = relative(dir, path).split("\\").join("/");
				for (const statement of statements(withoutComments(readFileSync(path, "utf8")))) {
					const text = statement.trim();
					const match =
						TYPE.exec(text) ??
						(file.startsWith("valibot/") ? SCHEMA_CONSTANT : CONSTANT).exec(text);
					if (match) found.set(`${file}:${match[1]}`, normalize(text));
				}
			}
		}
	};
	walk(dir);
	return found;
}

/** The picture: the declarations the message files reach, by name, sorted. */
export function protocolShape(root) {
	const all = declarations(root);
	const byName = new Map();
	for (const key of all.keys()) {
		const name = key.slice(key.indexOf(":") + 1);
		byName.set(name, [...(byName.get(name) ?? []), key]);
	}
	const reached = new Set([...all.keys()].filter((key) => ROOT_FILES.includes(key.split(":")[0])));
	const queue = [...reached];
	while (queue.length > 0) {
		const key = queue.pop();
		const file = key.slice(0, key.indexOf(":"));
		const text = all.get(key);
		// Names it uses, leaving out quoted strings, property keys (`id:`, `title?:`) and member
		// access (`v.string`).
		const code = text.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""');
		for (const word of new Set(code.match(/(?<![\w$.])[A-Za-z_$][\w$]*(?![\w$])(?!\??:)/g))) {
			// A name declared in the same file means that one; any other is imported.
			const own = `${file}:${word}`;
			for (const used of all.has(own) ? [own] : (byName.get(word) ?? [])) {
				if (!reached.has(used)) {
					reached.add(used);
					queue.push(used);
				}
			}
		}
	}
	return Object.fromEntries([...reached].sort().map((key) => [key, all.get(key)]));
}

/** What changed between two pictures, as declaration names. */
export function shapeChanges(stored, current) {
	const names = new Set([...Object.keys(stored), ...Object.keys(current)]);
	return [...names].filter((name) => stored[name] !== current[name]).sort();
}

/** The stored picture: `{ version, shape }`, or null when there is none yet. */
export function readStoredShape(root) {
	try {
		return JSON.parse(readFileSync(join(root, SHAPE_FILE), "utf8"));
	} catch {
		return null;
	}
}

/** The file text of a picture, as `--write-shape` stores it. */
export function shapeFileText(version, shape) {
	return `${JSON.stringify({ version, shape }, null, "\t")}\n`;
}

const WRITE = "node scripts/check-migrations.mjs --write-shape";

/**
 * What is wrong with the stored picture for this PROTOCOL_VERSION, each as a sentence that says
 * what to do; an empty list when it matches.
 */
export function shapeProblems(stored, current, version) {
	if (!stored) return [`${SHAPE_FILE} is missing. Run ${WRITE} and commit it.`];
	const changed = shapeChanges(stored.shape ?? {}, current);
	if (stored.version === version) {
		if (changed.length === 0) return [];
		const names = changed.slice(0, 8).join(", ") + (changed.length > 8 ? ", …" : "");
		return [
			`What the protocol carries changed (${names}) and PROTOCOL_VERSION did not, so a page ` +
				"opened before the release would keep its old cache and read the new shape wrong. " +
				`Raise PROTOCOL_VERSION in packages/protocol/src/messages.ts, then run ${WRITE}.`,
		];
	}
	return [
		`PROTOCOL_VERSION is ${version} and ${SHAPE_FILE} was written for ${stored.version}. ` +
			`Run ${WRITE} and commit it.`,
	];
}
