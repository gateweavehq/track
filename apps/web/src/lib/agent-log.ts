import type { Comment, Member } from "@gateweave/track-protocol";

/** The kind word after a seat header, such as `question` or `review-request`. */
const KIND = /^\s*([a-z][a-z-]*)/;

/**
 * Reads a first line such as `[Codex → Claude Orchestrator Local, cc Product] question · TRK-1 · …`:
 * how the agents' seats address each other. They write through a person's connection, so the
 * author alone does not tell their comments from that person's own.
 *
 * Read by position, never by a pattern that can backtrack, so a long line costs one pass. The
 * header is the first bracket, which must close on the same line and hold one arrow with a name
 * on each side. A bracket that is a Markdown link is a person's text: inline (`[a → b](…)`), by
 * reference (`[a → b][ref]`, `[a → b][]`), a reference definition (`[a → b]: …`), or a shortcut
 * reference whose definition is in the comment.
 */
function seatHeader(firstLine: string, body: string): { to: string; kind: string } | null {
	if (!firstLine.startsWith("[")) return null;
	const close = firstLine.indexOf("]");
	if (close < 0) return null;
	const inside = firstLine.slice(1, close);
	const arrow = inside.indexOf("→");
	if (arrow < 0 || inside.indexOf("→", arrow + 1) >= 0) return null;
	const from = inside.slice(0, arrow);
	const to = inside.slice(arrow + 1);
	if (!from.trim() || !to.trim()) return null;
	const next = firstLine[close + 1];
	if (next === "(" || next === "[" || next === ":") return null;
	if (definesReference(body, inside)) return null;
	return { to, kind: KIND.exec(firstLine.slice(close + 1))?.[1] ?? "" };
}

/** Whether `body` defines a Markdown reference `[label]: …`, labels compared as Markdown does. */
function definesReference(body: string, label: string): boolean {
	const wanted = referenceLabel(label);
	for (const line of body.split("\n")) {
		const start = line.length - line.trimStart().length;
		if (start > 3 || line[start] !== "[") continue;
		const close = line.indexOf("]", start);
		if (close < 0 || line[close + 1] !== ":") continue;
		if (referenceLabel(line.slice(start + 1, close)) === wanted) return true;
	}
	return false;
}

function referenceLabel(label: string): string {
	return label.trim().split(/\s+/).join(" ").toLowerCase();
}

/** A line that says who a request waits for, such as `waiting on: Maya, then a reviewer`. */
const WAITING_ON = /^waiting on:(.*)$/im;

/** What a person decides stays in sight even when an agent wrote it. */
const DECISION = "decision";

/** Requests stay in sight when they wait for a person; between agents they are the log's. */
const REQUESTS = new Set(["question", "review-request"]);

/**
 * Whether a comment belongs in a card's closed "Agent log" rather than among its comments.
 *
 * - A comment with a seat header goes there, unless it is a decision, or a question or review
 *   request whose recipients or "waiting on" line name one of `people`.
 * - Without a header, a comment by an agent member goes there.
 *
 * Everything else, and so every comment a person writes in the app, stays in sight: when in
 * doubt, a comment is shown.
 */
export function inAgentLog(
	comment: Pick<Comment, "body">,
	author: Pick<Member, "role"> | undefined,
	people: readonly string[] = [],
): boolean {
	const body = comment.body.trimStart();
	const firstLine = body.split("\n", 1)[0] ?? "";
	const header = seatHeader(firstLine, body);
	if (!header) return author?.role === "agent";
	if (header.kind === DECISION) return false;
	if (REQUESTS.has(header.kind)) {
		const addressed = [header.to, WAITING_ON.exec(body)?.[1] ?? ""].join(" ");
		return !people.some((name) => names(addressed, name));
	}
	return true;
}

/**
 * The names a request can call a person of the workspace by: the full name, and the first name
 * when it has three letters or more. Agent members are left out: they are the log's.
 */
export function personNames(members: Iterable<Pick<Member, "name" | "role">>): string[] {
	const out = new Set<string>();
	for (const member of members) {
		if (member.role === "agent") continue;
		const full = member.name.trim();
		if (!full) continue;
		out.add(full);
		const first = full.split(/\s+/)[0] ?? "";
		if (first.length >= 3) out.add(first);
	}
	return [...out];
}

/**
 * Text folded for comparing names: composed, lower case, and every i the same. A case-insensitive
 * pattern does not take Turkish `İ` for `i`, and `toLowerCase` turns it into `i` with a dot above,
 * so `YİĞİT` would not name Yiğit; dotless `ı` is folded too, whichever way a name was typed.
 */
function fold(text: string): string {
	return text
		.normalize("NFC")
		.replace(/[İIı]/g, "i")
		.toLowerCase()
		.replace(/i\u0307/g, "i");
}

function names(text: string, name: string): boolean {
	const escaped = fold(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(fold(text));
}
