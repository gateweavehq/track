import {
	type Activity,
	type Comment,
	defaultStatuses,
	type Issue,
	type Label,
	type Member,
	type MutationInput,
	type Project,
	type WorkflowStatus,
} from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import { readCsvImport } from "./csv";
import {
	type ImportedIssue,
	type ImportSource,
	type ImportTarget,
	importId,
	planImport,
	runImport,
} from "./plan";

const ada: Member = {
	id: "u1",
	name: "Ada Lovelace",
	email: "ada@example.test",
	image: null,
	role: "owner",
	proposes: [],
	removedAt: null,
};
const bug: Label = { id: "l1", name: "Bug", color: "#e5484d", createdAt: 1, updatedAt: 1 };
const launch: Project = {
	id: "p1",
	name: "Launch",
	description: null,
	status: "started",
	leadId: null,
	targetDate: null,
	createdAt: 1,
	updatedAt: 1,
};

function imported(
	overrides: Partial<ImportedIssue> & Pick<ImportedIssue, "sourceId">,
): ImportedIssue {
	return {
		title: "Imported",
		description: null,
		status: { name: "Todo", category: "unstarted" },
		priority: 0,
		labels: [],
		assignee: null,
		project: null,
		parentSourceId: null,
		startDate: null,
		dueDate: null,
		estimate: null,
		createdAt: null,
		url: null,
		reference: null,
		comments: [],
		...overrides,
	};
}

function target(issues: Issue[] = [], comments: Comment[] = []): ImportTarget {
	return {
		issues: new Map(issues.map((issue) => [issue.id, issue])),
		comments: new Map(comments.map((comment) => [comment.id, comment])),
		relations: new Map(),
		teams: [],
		statuses: defaultStatuses("t1", 1),
		labels: [bug],
		projects: [launch],
		members: [ada],
	};
}

type ArgsOf<N extends MutationInput["name"]> = Extract<MutationInput, { name: N }>["args"];

function argsOf<N extends MutationInput["name"]>(plan: { mutations: MutationInput[] }, name: N) {
	return plan.mutations
		.filter((mutation) => mutation.name === name)
		.map((mutation) => mutation.args as ArgsOf<N>);
}

describe("planImport", () => {
	const github: ImportSource = {
		name: "GitHub",
		labelColors: new Map([["needs triage", "#ededed"]]),
		issues: [
			imported({
				sourceId: "github:1#2",
				title: "  Crash   on\nsave ",
				description: "It crashes.",
				labels: ["bug", "Needs triage", "needs triage"],
				assignee: { name: "octocat", email: null },
				project: "launch",
				createdAt: Date.UTC(2024, 0, 2),
				url: "https://github.com/acme/api/issues/2",
				reference: "acme/api#2",
				parentSourceId: "github:1#1",
				comments: [
					{
						sourceId: "github:c2",
						body: "Second",
						author: "octocat",
						createdAt: Date.UTC(2024, 0, 4),
					},
					{ sourceId: "github:c1", body: "First", author: null, createdAt: Date.UTC(2024, 0, 3) },
					{ sourceId: "github:c3", body: "   ", author: "x", createdAt: null },
				],
			}),
			imported({
				sourceId: "github:1#1",
				title: "Epic",
				assignee: { name: "Ada", email: "ADA@example.test" },
				project: "Roadmap",
				createdAt: Date.UTC(2024, 0, 1),
				dueDate: "2024-02-30",
				estimate: 2.5,
			}),
		],
	};

	it("creates what is missing, matches what is there, and keeps the source's order", async () => {
		const plan = await planImport(github, target(), "t1");
		expect(plan.mutations.map((mutation) => mutation.name)).toEqual([
			"project.create",
			"issue.create",
			"label.create",
			"issue.create",
			"comment.create",
			"comment.create",
		]);
		expect(plan).toMatchObject({ issues: 2, comments: 2, skipped: 0 });
		expect(plan.newLabels).toEqual(["Needs triage"]);
		expect(plan.newProjects).toEqual(["Roadmap"]);
		expect(argsOf(plan, "label.create")[0]).toMatchObject({ color: "#ededed" });

		const [epic, crash] = argsOf(plan, "issue.create");
		// The parent first, assigned by email in any case; an impossible date and a fraction dropped.
		expect(epic).toMatchObject({
			id: await importId("github:1#1"),
			teamId: "t1",
			title: "Epic",
			assigneeId: "u1",
			dueDate: null,
			estimate: null,
			createdAt: Date.UTC(2024, 0, 1),
		});
		expect(crash).toMatchObject({
			title: "Crash on save",
			parentId: epic?.id,
			projectId: "p1",
			labelIds: ["l1", argsOf(plan, "label.create")[0]?.id],
			assigneeId: null,
		});
		expect(crash?.description).toBe(
			"It crashes.\n\n_Imported from [acme/api#2](https://github.com/acme/api/issues/2). Assigned in GitHub to octocat._",
		);
		expect(crash && epic && crash.sortOrder > epic.sortOrder).toBe(true);

		const comments = argsOf(plan, "comment.create");
		expect(comments.map((comment) => comment.body)).toEqual([
			"First",
			"_octocat wrote in GitHub:_\n\nSecond",
		]);
		expect(comments.every((comment) => comment.issueId === crash?.id)).toBe(true);
		expect(comments[0]?.createdAt).toBe(Date.UTC(2024, 0, 3));
	});

	it("puts each issue in its team's status of the same name, else the first of its kind", async () => {
		const qa: WorkflowStatus = {
			id: "t1/qa",
			teamId: "t1",
			key: "qa",
			name: "Ready for QA",
			category: "started",
			color: null,
			sortOrder: "a2",
			createdAt: 1,
			updatedAt: 1,
			removedAt: null,
		};
		const source: ImportSource = {
			name: "Linear",
			issues: [
				imported({ sourceId: "a", status: { name: "ready for qa", category: "started" } }),
				imported({ sourceId: "b", status: { name: "Shipped", category: "completed" } }),
				imported({ sourceId: "c", status: { name: "Doing", category: "started" } }),
			],
		};
		const plan = await planImport(
			source,
			{ ...target(), statuses: [...defaultStatuses("t1", 1), qa] },
			"t1",
		);
		expect(argsOf(plan, "issue.create").map((args) => args.status)).toEqual([
			"qa",
			"done",
			"in_progress",
		]);

		// A team the import makes starts with the built-in statuses.
		const kept = await planImport(
			{ name: "Linear", issues: [imported({ sourceId: "d", team: { key: "NEW", name: "New" } })] },
			target(),
			"t1",
			{ keepTeams: true },
		);
		expect(argsOf(kept, "issue.create")[0]?.status).toBe("todo");
	});

	// TRK-79: names the server would refuse, a NUL or half an emoji, are cleaned before the check
	// that would otherwise send the team's issues elsewhere or drop the status.
	it("cleans team and status names, and cuts them without splitting an emoji", async () => {
		const status = {
			key: "qa",
			name: "Ready\0 for QA",
			category: "started" as const,
			color: null,
			sortOrder: "a2",
		};
		const plan = await planImport(
			{
				name: "Linear",
				teamStatuses: new Map([["LONG", [status]]]),
				issues: [
					imported({ sourceId: "a", team: { key: "LONG", name: `${"x".repeat(63)}🧪` } }),
					imported({ sourceId: "b", team: { key: "NUL", name: "Design\0 🎨" } }),
				],
			},
			target(),
			"t1",
			{ keepTeams: true },
		);
		const teams = argsOf(plan, "team.create");
		expect(teams.map(({ key, name }) => ({ key, name }))).toEqual([
			{ key: "LONG", name: "x".repeat(63) },
			{ key: "NUL", name: "Design 🎨" },
		]);
		expect(argsOf(plan, "issue.create").map((args) => args.teamId)).toEqual(
			teams.map((team) => team.id),
		);
		expect(argsOf(plan, "status.create")).toEqual([
			expect.objectContaining({ teamId: teams[0]?.id, name: "Ready for QA" }),
		]);
	});

	it("skips what an earlier run imported, and brings in what is new", async () => {
		const first = await planImport(github, target(), "t1");
		const [epic, crash] = argsOf(first, "issue.create");
		const [comment] = argsOf(first, "comment.create");
		const existing = [epic, crash].map(
			(args) => ({ ...args, number: 1, version: 1 }) as unknown as Issue,
		);
		const again = await planImport(
			github,
			target(existing, [{ ...comment, authorId: "u1", updatedAt: 1 } as unknown as Comment]),
			"t1",
		);
		expect(again).toMatchObject({ issues: 0, comments: 1, skipped: 3 });
		expect(again.mutations.map((mutation) => mutation.name)).toEqual(["comment.create"]);
	});

	it("gives the same source item the same id", async () => {
		expect(await importId("github:1#2")).toBe(await importId("github:1#2"));
		expect(await importId("github:1#2")).not.toBe(await importId("github:1#3"));
		expect(await importId("x")).toMatch(/^import-[0-9a-f]{32}$/);
	});
});

describe("runImport", () => {
	it("keeps a window of mutations waiting, and reports refusals", async () => {
		const mutations: MutationInput[] = Array.from({ length: 25 }, (_, index) => ({
			name: "label.create",
			args: { id: `l${index}`, name: `Label ${index}`, color: "#e5484d" },
		}));
		let waiting = 0;
		let most = 0;
		const progress: number[] = [];
		const result = await runImport(
			async (mutation) => {
				waiting++;
				most = Math.max(most, waiting);
				await new Promise((resolve) => setTimeout(resolve, 1));
				waiting--;
				if (mutation.name === "label.create" && mutation.args.id === "l3") {
					throw new Error('A label named "Label 3" already exists');
				}
				return 1;
			},
			mutations,
			(update) => progress.push(update.done),
			undefined,
			5,
		);
		expect(most).toBeLessThanOrEqual(5);
		expect(result.done).toBe(25);
		expect(result.failed.map((failure) => failure.message)).toEqual([
			'A label named "Label 3" already exists',
		]);
		expect(progress.at(-1)).toBe(25);
	});

	it("stops sending when asked to", async () => {
		const controller = new AbortController();
		const sent: string[] = [];
		const mutations: MutationInput[] = ["a", "b", "c"].map((id) => ({
			name: "label.create",
			args: { id, name: id, color: "#e5484d" },
		}));
		await runImport(
			async (mutation) => {
				if (mutation.name === "label.create") sent.push(mutation.args.id);
				controller.abort();
				return 1;
			},
			mutations,
			() => {},
			controller.signal,
		);
		expect(sent).toEqual(["a"]);
	});
});

describe("two spreadsheets that number their rows alike", () => {
	const chairs = "Number,Title\n1,Order the chairs\n2,Book the room\n3,Send invites\n";
	const garden = "Number,Title\n1,Water the plants\n2,Buy soil\n";

	/** What the workspace holds once these mutations are in. */
	const after = (before: ImportTarget, mutations: MutationInput[]): ImportTarget => {
		const issues = new Map(before.issues);
		const comments = new Map(before.comments);
		for (const mutation of mutations) {
			if (mutation.name === "issue.create") {
				issues.set(mutation.args.id, {
					...mutation.args,
					archivedAt: null,
				} as unknown as Issue);
			}
			if (mutation.name === "comment.create") {
				comments.set(mutation.args.id, mutation.args as unknown as Comment);
			}
		}
		return { ...before, issues, comments };
	};
	const plan = (csv: string, into: ImportTarget) =>
		planImport(readCsvImport(csv).source, into, "t1");

	it("brings both in, and neither a second time", async () => {
		const first = await plan(chairs, target());
		const second = await plan(garden, after(target(), first.mutations));
		expect(second).toMatchObject({ issues: 2, skipped: 0 });
		const both = after(after(target(), first.mutations), second.mutations);
		expect(await plan(chairs, both)).toMatchObject({ issues: 0, skipped: 3 });
		expect(await plan(garden, both)).toMatchObject({ issues: 0, skipped: 2 });
	});

	it("knows its own sheet again though issues were renamed since", async () => {
		const first = await plan(chairs, target());
		const held = after(target(), first.mutations);
		const renamed = [...held.issues.values()][0] as Issue;
		const issues = new Map(held.issues).set(renamed.id, { ...renamed, title: "Order the stools" });
		expect(await plan(chairs, { ...held, issues })).toMatchObject({ issues: 0, skipped: 3 });
	});

	it("keeps each sheet's comments with its own issues", async () => {
		const with_ = (title: string, comment: string) =>
			`Number,Title,Comment\n1,${title},${comment}\n`;
		const first = await plan(with_("Chairs", "Blue ones"), target());
		const second = await plan(with_("Plants", "Every week"), after(target(), first.mutations));
		expect(second).toMatchObject({ issues: 1, comments: 1, skipped: 0 });
	});

	it("reports a row repeated in one file, and keeps two that only share a number", async () => {
		const repeated = await plan("Number,Title\n1,Chairs\n1,Chairs\n1,Tables\n", target());
		expect(repeated).toMatchObject({ issues: 2, repeatedNotes: ["1 repeated issue skipped."] });
		const reordered = await plan(
			"Number,Title\n1,Tables\n1,Chairs\n",
			after(target(), repeated.mutations),
		);
		expect(reordered).toMatchObject({ issues: 0, skipped: 2 });
	});

	it("says on the review screen what could not be read", async () => {
		const planned = await plan("Title,Due date\nChairs,soon\n", target());
		expect(planned.repeatedNotes).toEqual([
			"1 date could not be read and stays empty. Write dates as 2026-12-31 or 31.12.2026.",
		]);
	});
});

describe("an import that stopped before its last step", () => {
	const done = { name: "Done", category: "completed" as const };
	const source: ImportSource = {
		name: "Track",
		issues: ["a", "b", "c"].map((name, at) =>
			imported({ sourceId: `track:${name}`, status: done, archived: true, createdAt: at + 1 }),
		),
	};
	const teams = {
		teams: [{ id: "t1", key: "ENG" }] as ImportTarget["teams"],
		statuses: defaultStatuses("t1", 0),
	};
	const held = async (archived: string[]) =>
		Promise.all(
			["a", "b", "c"].map(
				async (name) =>
					({
						id: await importId(`track:${name}`),
						teamId: "t1",
						status: "done",
						title: "Imported",
						sortOrder: "a0",
						archivedAt: archived.includes(name) ? 5 : null,
					}) as unknown as Issue,
			),
		);
	const archives = async (into: ImportTarget) =>
		(await planImport(source, into, "t1")).mutations.flatMap((mutation) =>
			mutation.name === "issue.archive" ? [mutation.args.id] : [],
		);
	const ids = (...names: string[]) => Promise.all(names.map((name) => importId(`track:${name}`)));

	it("archives what an earlier run brought in and did not archive", async () => {
		expect(await archives({ ...target(await held([])), ...teams })).toEqual(
			await ids("a", "b", "c"),
		);
		expect(await archives({ ...target(await held(["a"])), ...teams })).toEqual(await ids("b", "c"));
	});

	it("leaves what a person restored", async () => {
		const issues = await held([]);
		const history = new Map([
			[
				"act",
				{ issueId: issues[1]?.id, change: { type: "archived", archived: false } } as Activity,
			],
		]);
		expect(await archives({ ...target(issues), ...teams, history })).toEqual(await ids("a", "c"));
		// A restore soon after leaves no history, but what comes before an archived one was reached.
		expect(await archives({ ...target(await held(["b"])), ...teams })).toEqual(await ids("c"));
	});
});
