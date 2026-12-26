import { expect, it } from "vitest";
import { inAgentLog } from "./agent-log";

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

it("keeps a decision, a question and a review request in sight, whoever wrote them", () => {
	for (const type of ["decision", "question", "review-request"]) {
		const body = `[Claude Orchestrator Local → Product] ${type} · AGT-1 · what now? · reply: yes`;
		expect(inAgentLog(comment(body), person), type).toBe(false);
		expect(inAgentLog(comment(body), agent), type).toBe(false);
	}
});

it("reads only a header at the very start, with an arrow", () => {
	expect(inAgentLog(comment("See [the docs → setup] for more."), person)).toBe(false);
	expect(inAgentLog(comment("[For Orchestrator / Codex] Flow · request"), person)).toBe(false);
	expect(inAgentLog(comment("Note\n[Codex → Product] status"), person)).toBe(false);
});
