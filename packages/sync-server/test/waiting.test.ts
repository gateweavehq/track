import { describe, expect, it } from "vitest";
import { waitingFor, waitingSummaries } from "../src/waiting";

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

describe("waiting summaries", () => {
	it("matches the feed digest of the current UTF-8 body without forwarding raw text", async () => {
		const edited = {
			...question,
			body: "G\u00fcncel \ud83d\udc3e\n\u0130kinci sat\u0131r",
			bodyHash: "untrusted",
		};
		const page = await waitingSummaries([edited], "a", 1);
		expect(page).toEqual({
			items: [
				{
					issueId: "one",
					commentId: "q",
					bodyHash: "e7bbed0d35e37806c813a05bcb195de08f93b338e5211575f8648cb64ff7651b",
				},
			],
			hasMore: false,
		});
		expect((await waitingSummaries([question], "a", 1)).items[0]?.bodyHash).toBe(
			"58cece1b9781cdedf25b79aa190745b19cc03aae5c1f9609d68bf0e74a358c25",
		);
	});

	it("resolves the whole thread before limiting the page and reports remaining questions", async () => {
		const next = { ...question, id: "next" };
		const later = { ...question, id: "later" };
		const closed = { ...answer, body: "Answered" };
		const page = await waitingSummaries([question, next, later, closed], "b", 1);
		expect(page.items.map((row) => row.commentId)).toEqual(["next"]);
		expect(page.hasMore).toBe(true);
		expect(await waitingSummaries([question, closed], "a", 1)).toEqual({
			items: [],
			hasMore: false,
		});
	});

	it("leaves closed, unrelated and out-of-window bodies unread", async () => {
		const hidden = {
			...question,
			get body(): string {
				throw new Error("Unneeded body");
			},
		};
		const other = {
			...question,
			id: "other",
			waitingOn: ["c"],
			get body(): string {
				throw new Error("Other recipient");
			},
		};
		const later = {
			...question,
			id: "later",
			get body(): string {
				throw new Error("Outside window");
			},
		};
		const page = await waitingSummaries(
			[hidden, other, { ...question, id: "open" }, later, { ...answer, body: "ok" }],
			"a",
			1,
		);
		expect(page.items.map((item) => item.commentId)).toEqual(["open"]);
	});

	it("resumes after the last open comment and rejects stale or unrelated positions", async () => {
		const rows = [question, { ...question, id: "middle" }, { ...question, id: "last" }];
		const first = await waitingSummaries(rows, "a", 2);
		expect(first.items.map((row) => row.commentId)).toEqual(["q", "middle"]);
		const next = await waitingSummaries(rows, "a", 2, first.items.at(-1)?.commentId);
		expect(next.items.map((row) => row.commentId)).toEqual(["last"]);
		expect(next.hasMore).toBe(false);
		const answered = [...rows, { ...answer, body: "ok", ackOf: "middle" }];
		await expect(waitingSummaries(answered, "a", 2, "middle")).rejects.toThrow("Restart");
		await expect(waitingSummaries(rows, "c", 2, "middle")).rejects.toThrow("Restart");
		await expect(waitingSummaries(rows, "a", 2, "unknown")).rejects.toThrow("Restart");
	});

	it("rejects invalid limits instead of silently hiding requests", async () => {
		for (const limit of [0, -1, 1.5, NaN, Infinity])
			await expect(waitingSummaries([question], "a", limit)).rejects.toThrow(RangeError);
	});
});
