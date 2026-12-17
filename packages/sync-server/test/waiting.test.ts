import { describe, expect, it } from "vitest";
import { waitingFor } from "../src/waiting";

const question = {
	id: "q",
	issueId: "one",
	waitingOn: ["a", "b"],
	requiresReply: true,
	body: "Who owns this?",
};
const receipt = { id: "receipt", issueId: "one", waitingOn: [], requiresReply: false };
const answer = { ...receipt, id: "answer", ackOf: question.id };

describe("waiting for an answer", () => {
	it("keeps a delivered question open until one answer closes it for every recipient", () => {
		for (const recipient of question.waitingOn) {
			expect(waitingFor([question, receipt], recipient)).toEqual([question]);
			expect(waitingFor([question, receipt, answer], recipient)).toEqual([]);
		}
		expect(waitingFor([question], "c")).toEqual([]);
		expect(waitingFor([{ ...question, requiresReply: false }], "a")).toEqual([]);
	});

	it("keeps an edited question closed even when the answer appears first", () => {
		const edited = { ...question, body: "Updated question", waitingOn: ["c"] };
		expect(waitingFor([answer, edited], "c")).toEqual([]);
	});

	it("shows only the last replacement even if the recipients change", () => {
		const second = { ...question, id: "q2", supersedes: question.id };
		const third = { ...question, id: "q3", supersedes: second.id, waitingOn: ["c"] };
		const rows = [third, question, second, answer];
		expect(waitingFor(rows, "a")).toEqual([]);
		expect(waitingFor(rows, "c")).toEqual([third]);
		expect(waitingFor([...rows, { ...answer, id: "a3", ackOf: third.id }], "c")).toEqual([]);
	});

	it("ignores references from other issues and self-references", () => {
		const other = { ...answer, issueId: "two" };
		const self = { ...question, supersedes: question.id };
		expect(waitingFor([self, other], "a")).toEqual([self]);
	});
});
