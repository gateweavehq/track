import { inAgentLog, personNames } from "@gateweave/track-protocol";
import { expect, it } from "vitest";

const person = { role: "member" as const };
const agent = { role: "agent" as const };
const comment = (body: string) => ({ body });

it("keeps a person's own comment in sight", () => {
	expect(inAgentLog(comment("Looks good, ship it."), person)).toBe(false);
	expect(inAgentLog(comment("Looks good."), { role: "owner" })).toBe(false);
	// A comment by someone no longer in the directory is shown too.
	expect(inAgentLog(comment("Old note"), undefined)).toBe(false);
});

it("puts an agent member's comment in the log", () => {
	expect(inAgentLog(comment("Took the task."), agent)).toBe(true);
});

it("puts a seat's comment in the log by its first line, whoever's connection wrote it", () => {
	for (const body of [
		"[Codex → Claude Orchestrator Local] status · AGT-1 · approved · reply: no\nwaiting on: nobody",
		"[Product → Claude Orchestrator Local, for a Devin seat] review-started · x",
		"[Devin seat A → the author, cc Claude Orchestrator Local] verdict · **APPROVE** at abc",
		"  [Shops → Indonesia] facts · head start",
		"[Pipeline → Orchestrator]\nno type on the first line",
	])
		expect(inAgentLog(comment(body), person), body).toBe(true);
});

it("keeps a decision in sight, whoever wrote it", () => {
	const body = "[Claude Orchestrator Local → Product] decision · AGT-1 · ship it · reply: no";
	expect(inAgentLog(comment(body), person)).toBe(false);
	expect(inAgentLog(comment(body), agent)).toBe(false);
});

it("keeps a request in sight when its header or waiting line names a person", () => {
	const people = personNames([
		{ name: "Yiğit Tanrıverdi", role: "owner" },
		{ name: "Maya Chen", role: "member" },
		{ name: "Coder", role: "agent" },
	]);
	for (const type of ["question", "review-request"]) {
		const toPerson = `[Product → Yiğit] ${type} · AGT-1 · which colour? · reply: yes`;
		expect(inAgentLog(comment(toPerson), person, people), toPerson).toBe(false);
		const waiting = `[Product → Claude Orchestrator Local] ${type} · AGT-1 · x\nwaiting on: Maya Chen, by Monday`;
		expect(inAgentLog(comment(waiting), person, people), waiting).toBe(false);
		const between = `[Product → Claude Orchestrator Local, for a Devin seat] ${type} · AGT-1 · x\nwaiting on: Claude Orchestrator Local`;
		expect(inAgentLog(comment(between), person, people), between).toBe(true);
		const toAgent = `[Product → Coder] ${type} · AGT-1 · x\nwaiting on: Coder`;
		expect(inAgentLog(comment(toAgent), person, people), toAgent).toBe(true);
	}
	// A name inside a word is not that person.
	const inWord = "[Product → Mayapple bot] question · x\nwaiting on: nobody";
	expect(inAgentLog(comment(inWord), person, people)).toBe(true);
	// Only the recipients count, not who asks.
	const fromPerson =
		"[Maya → Claude Orchestrator Local] question · x\nwaiting on: Claude Orchestrator Local";
	expect(inAgentLog(comment(fromPerson), person, people)).toBe(true);
});

it("keeps a person's Markdown link and a header without names in sight", () => {
	for (const body of [
		"[Design → checkout](https://example.com) Please review this.",
		"[ → Product] status · x",
		"[Codex → ] status · x",
		"[→] status",
	])
		expect(inAgentLog(comment(body), person), body).toBe(false);
});

it("reads only a header at the very start, with an arrow", () => {
	expect(inAgentLog(comment("See [the docs → setup] for more."), person)).toBe(false);
	expect(inAgentLog(comment("[For Orchestrator / Codex] Flow · request"), person)).toBe(false);
	expect(inAgentLog(comment("Note\n[Codex → Product] status"), person)).toBe(false);
});

it("finds a Turkish name in capitals, and any i the name was typed with", () => {
	const people = personNames([{ name: "Yiğit Tanrıverdi", role: "owner" }]);
	for (const to of ["YİĞİT", "Yiğit", "yiğit", "YIĞIT", "YİĞİT TANRIVERDİ", "Yiğit Tanrıverdi"]) {
		const body = `[Codex → ${to}] question · x`;
		expect(inAgentLog(comment(body), person, people), to).toBe(false);
		const waiting = `[Codex → Claude Orchestrator Local] review-request · x\nwaiting on: ${to}`;
		expect(inAgentLog(comment(waiting), person, people), waiting).toBe(false);
	}
	// Folding does not join a name to a longer word.
	expect(inAgentLog(comment("[Codex → YİĞİTLER] question · x"), person, people)).toBe(true);
	const english = personNames([{ name: "Ivan Ilić", role: "member" }]);
	expect(inAgentLog(comment("[Codex → IVAN] question · x"), person, english)).toBe(false);
});

it("reads a long line without a header in one pass", () => {
	// A pattern that backtracked took seconds on these (track#620 review).
	for (const body of [
		`[${"a".repeat(20_000)}→${"b".repeat(20_000)}`,
		`[${"a ".repeat(20_000)}→${" b".repeat(20_000)}`,
		`[${"→".repeat(20_000)}]`,
	]) {
		const started = performance.now();
		expect(inAgentLog(comment(body), person)).toBe(false);
		expect(performance.now() - started).toBeLessThan(50);
	}
});

it("ends the header at its first closing bracket", () => {
	// A later bracket is no part of the recipient, so the kind is still read.
	expect(inAgentLog(comment("[Agent → Product] decision · approved [done]"), person)).toBe(false);
	expect(
		inAgentLog(comment("[Agent → Maya] question · choose [red] or [blue]"), person, ["Maya"]),
	).toBe(false);
	expect(inAgentLog(comment("[Agent → Product] status · see [done]"), person)).toBe(true);
});

it("keeps a person's reference links in sight", () => {
	for (const body of [
		"[Design → checkout][ref] Please review this.\n\n[ref]: https://example.com",
		"[Design → checkout][] Please review this.\n\n[design → checkout]: https://example.com",
		"[Design → checkout] Please review this.\n\n[DESIGN  →  checkout]: https://example.com",
		"[Design → checkout]: https://example.com",
	])
		expect(inAgentLog(comment(body), person), body).toBe(false);
	// A definition of some other label does not make a seat header a link.
	expect(
		inAgentLog(comment("[Codex → Product] status · x\n\n[ref]: https://example.com"), person),
	).toBe(true);
});

it("reads how a comment was written, and what it asks of whom, when that was recorded", () => {
	const ids = new Set(["maya"]);
	const routing = { type: "question" as const, waiting_on: ["maya"], open: true };
	const seatHeaded = comment("[Codex → Product] status · x");
	expect(inAgentLog({ ...seatHeaded, via: "app" }, person, [], ids)).toBe(false);
	expect(inAgentLog({ body: "Done.", via: "mcp" }, person, [], ids)).toBe(true);
	expect(inAgentLog({ body: "Which?", via: "mcp", routingState: routing }, person, [], ids)).toBe(
		false,
	);
	for (const changed of [
		{ ...routing, open: false },
		{ ...routing, waiting_on: ["a-seat"] },
		{ ...routing, type: "status" as const },
	]) {
		expect(inAgentLog({ body: "x", via: "mcp", routingState: changed }, person, [], ids)).toBe(
			true,
		);
	}
	const decided = { ...routing, type: "decision" as const, open: false };
	expect(inAgentLog({ body: "x", via: "mcp", routingState: decided }, agent, [], ids)).toBe(false);
});
