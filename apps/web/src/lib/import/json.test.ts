import {
	type Comment,
	defaultStatuses,
	type Issue,
	type IssueRelation,
	type Label,
	type Member,
	type MutationInput,
	type Project,
	type ProjectUpdate,
	type Team,
	type WorkflowStatus,
} from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import { type ExportSource, workspaceToJson } from "#/lib/export";
import { readCsvImport } from "./csv";
import { readJsonImport } from "./json";
import {
	type ImportProgress,
	type ImportTarget,
	importId,
	planImport,
	restoreImportSources,
} from "./plan";

// The JSON export, read back into another workspace: what one Track writes, another takes in.

const eng: Team = {
	id: "t1",
	key: "ENG",
	name: "Engineering",
	cycles: null,
	archiveAfterMonths: null,
	closeAfterMonths: null,
	intakeForm: false,
	intakeEmail: false,
	intakeFollowers: [],
	createdAt: 1,
	updatedAt: 1,
};
const ops: Team = {
	id: "t2",
	key: "OPS",
	name: "Operations",
	cycles: null,
	archiveAfterMonths: null,
	closeAfterMonths: null,
	intakeForm: false,
	intakeEmail: false,
	intakeFollowers: [],
	createdAt: 1,
	updatedAt: 1,
};
const ada: Member = {
	id: "u1",
	name: "Ada",
	email: "ada@example.test",
	image: null,
	role: "owner",
	proposes: [],
	removedAt: null,
};
const grace: Member = { ...ada, id: "u2", name: "Grace", email: "grace@example.test" };
const bug: Label = { id: "l1", name: "Bug", color: "#e5484d", createdAt: 1, updatedAt: 1 };
const launch: Project = {
	id: "p1",
	name: "Launch",
	description: "Ship it",
	status: "started",
	leadId: "u2",
	targetDate: "2026-12-01",
	createdAt: 1,
	updatedAt: 1,
};

function issue(overrides: Partial<Issue> & Pick<Issue, "id" | "teamId" | "number">): Issue {
	return {
		title: "Title",
		description: null,
		status: "backlog",
		priority: 0,
		assigneeId: null,
		creatorId: "u1",
		projectId: null,
		cycleId: null,
		parentId: null,
		startDate: null,
		dueDate: null,
		estimate: null,
		labelIds: [],
		sortOrder: "a0",
		version: 1,
		createdAt: 1,
		updatedAt: 1,
		archivedAt: null,
		intake: false,
		outboundExcluded: false,
		...overrides,
	};
}

/** A team's own status, after the built-in In Review. */
function status(
	overrides: Partial<WorkflowStatus> & Pick<WorkflowStatus, "id" | "teamId" | "key" | "name">,
): WorkflowStatus {
	return {
		category: "started",
		color: null,
		sortOrder: "a2",
		createdAt: 1,
		updatedAt: 1,
		removedAt: null,
		...overrides,
	};
}

const epicIssue = issue({ id: "i1", teamId: "t1", number: 1, title: "Epic", createdAt: 10 });
const outageIssue = issue({
	id: "i2",
	teamId: "t2",
	number: 4,
	title: "Fix the outage",
	status: "in_progress",
	priority: 1,
	assigneeId: "u2",
	projectId: "p1",
	parentId: "i1",
	dueDate: "2026-11-20",
	estimate: 3,
	labelIds: ["l1"],
	createdAt: 20,
});
const reply: Comment = {
	id: "c1",
	issueId: "i2",
	authorId: "u2",
	body: "On it.",
	createdAt: 30,
	updatedAt: 30,
};
const blocks: IssueRelation = {
	id: "r1",
	type: "blocks",
	issueId: "i2",
	relatedIssueId: "i1",
	creatorId: "u1",
	createdAt: 40,
};
const atRisk: ProjectUpdate = {
	id: "u1",
	projectId: "p1",
	authorId: "u2",
	health: "at_risk",
	body: "The outage slowed us down.",
	createdAt: 50,
	updatedAt: 50,
};
const exported: ExportSource = {
	workspace: { slug: "acme", name: "Acme" },
	teams: [eng, ops],
	// Acme calls In Progress "Doing", and the import finds it in the other workspace by category.
	statuses: [
		...defaultStatuses("t1", 1).map((status) =>
			status.key === "in_progress" ? { ...status, name: "Doing" } : status,
		),
		...defaultStatuses("t2", 1),
	],
	members: [ada, grace],
	labels: [bug],
	projects: [launch],
	projectUpdates: [atRisk],
	issues: [epicIssue, outageIssue],
	comments: [reply],
	activities: [],
	relations: [blocks],
	cycles: [],
};

/** Another workspace: it has Engineering (as ENG) and Grace, and nothing else of Acme's. */
function elsewhere(overrides: Partial<ImportTarget> = {}): ImportTarget {
	return {
		issues: new Map(),
		comments: new Map(),
		relations: new Map(),
		teams: [{ ...eng, id: "home-eng", name: "Core" }],
		statuses: defaultStatuses("home-eng", 1),
		labels: [],
		projects: [],
		members: [{ ...grace, id: "home-grace" }],
		...overrides,
	};
}

type ArgsOf<N extends MutationInput["name"]> = Extract<MutationInput, { name: N }>["args"];

function argsOf<N extends MutationInput["name"]>(mutations: MutationInput[], name: N) {
	return mutations
		.filter((mutation) => mutation.name === name)
		.map((mutation) => mutation.args as ArgsOf<N>);
}

describe("readJsonImport", () => {
	it("brings issues back with their comments, relations, labels, project and parent", async () => {
		const { source } = readJsonImport(workspaceToJson(exported));
		expect(source.name).toBe("Acme");
		const plan = await planImport(source, elsewhere(), "home-eng");
		expect(plan).toMatchObject({
			issues: 2,
			comments: 1,
			relations: 1,
			projectUpdates: 1,
			skipped: 0,
		});
		expect(plan.newLabels).toEqual(["Bug"]);
		expect(plan.newProjects).toEqual(["Launch"]);
		expect(plan.newTeams).toEqual([]);

		const [label] = argsOf(plan.mutations, "label.create");
		expect(label?.color).toBe("#e5484d");
		const [project] = argsOf(plan.mutations, "project.create");
		expect(project).toMatchObject({
			description: "Ship it",
			status: "started",
			leadId: "home-grace",
			targetDate: "2026-12-01",
		});

		const [epic, outage] = argsOf(plan.mutations, "issue.create");
		expect(epic).toMatchObject({ title: "Epic", teamId: "home-eng", createdAt: 10 });
		expect(outage).toMatchObject({
			title: "Fix the outage",
			teamId: "home-eng",
			status: "in_progress",
			priority: 1,
			assigneeId: "home-grace",
			projectId: project?.id,
			parentId: epic?.id,
			dueDate: "2026-11-20",
			estimate: 3,
			labelIds: [label?.id],
			createdAt: 20,
		});
		const [comment] = argsOf(plan.mutations, "comment.create");
		expect(comment).toMatchObject({
			issueId: outage?.id,
			body: "_Grace wrote in Acme:_\n\nOn it.",
			createdAt: 30,
		});
		const [update] = argsOf(plan.mutations, "projectUpdate.create");
		expect(update).toEqual({
			id: await importId("track:u1"),
			projectId: project?.id,
			health: "at_risk",
			body: "_Grace wrote in Acme:_\n\nThe outage slowed us down.",
			createdAt: 50,
		});
		const names = plan.mutations.map((mutation) => mutation.name);
		expect(names.indexOf("project.create")).toBeLessThan(names.indexOf("projectUpdate.create"));
		const [relation] = argsOf(plan.mutations, "relation.create");
		expect(relation).toEqual({
			id: await importId("track:r1"),
			type: "blocks",
			issueId: outage?.id,
			relatedIssueId: epic?.id,
		});
		// Relations come last, once both of their issues exist.
		expect(plan.mutations.at(-1)?.name).toBe("relation.create");
	});

	it("keeps the file's teams when asked: matched by key, else created", async () => {
		const { source } = readJsonImport(workspaceToJson(exported));
		const plan = await planImport(source, elsewhere(), "home-eng", { keepTeams: true });
		const [team] = argsOf(plan.mutations, "team.create");
		expect(team).toMatchObject({ key: "OPS", name: "Operations" });
		expect(plan.newTeams).toEqual(["Operations (OPS)"]);
		const [epic, outage] = argsOf(plan.mutations, "issue.create");
		expect(epic?.teamId).toBe("home-eng");
		expect(outage?.teamId).toBe(team?.id);
		const names = plan.mutations.map((mutation) => mutation.name);
		expect(names.indexOf("team.create")).toBeLessThan(names.lastIndexOf("issue.create"));
	});

	it("brings a team's own statuses along when it keeps the file's teams", async () => {
		// Operations added "Ready for QA" after In Review, and removed "Blocked".
		const qa = status({
			id: "t2/qa",
			teamId: "t2",
			key: "qa",
			name: "Ready for QA",
			color: "#0ea5e9",
		});
		const blocked = { ...qa, id: "t2/blocked", key: "blocked", name: "Blocked", removedAt: 5 };
		const withQa: ExportSource = {
			...exported,
			statuses: [...exported.statuses, qa, blocked],
			issues: [epicIssue, { ...outageIssue, status: "qa" }],
		};
		const { source } = readJsonImport(workspaceToJson(withQa));

		// Into an empty workspace, as a team the import makes: the statuses arrive as they were.
		const empty = elsewhere({ teams: [], statuses: [], members: [] });
		const plan = await planImport(source, empty, "home-eng", { keepTeams: true });
		const teamsMade = argsOf(plan.mutations, "team.create");
		const opsId = teamsMade.find((team) => team.key === "OPS")?.id;
		const engId = teamsMade.find((team) => team.key === "ENG")?.id;
		const created = argsOf(plan.mutations, "status.create");
		// ENG's "Doing" is its In Progress renamed: the same status, so nothing is added there.
		expect(created).toEqual([
			{
				teamId: opsId,
				key: "qa",
				name: "Ready for QA",
				category: "started",
				color: "#0ea5e9",
				sortOrder: expect.any(String),
			},
		]);
		expect((created[0]?.sortOrder ?? "") > "a1").toBe(true);
		expect(plan.newStatuses).toEqual(["Ready for QA (OPS)"]);
		const [epic, outage] = argsOf(plan.mutations, "issue.create");
		expect(epic).toMatchObject({ teamId: engId, status: "backlog" });
		expect(outage).toMatchObject({ teamId: opsId, status: "qa" });
		const names = plan.mutations.map((mutation) => mutation.name);
		expect(names.indexOf("team.create")).toBeLessThan(names.indexOf("status.create"));
		expect(names.indexOf("status.create")).toBeLessThan(names.lastIndexOf("issue.create"));

		// Into one chosen team, statuses are matched as before and none is added.
		const into = await planImport(source, empty, "home-eng");
		expect(argsOf(into.mutations, "status.create")).toEqual([]);
		expect(into.newStatuses).toEqual([]);
	});

	it("adds a status to a team that is here under a key it once used, with another key", async () => {
		const qa = status({ id: "t1/qa", teamId: "t1", key: "qa", name: "Ready for QA" });
		const { source } = readJsonImport(
			workspaceToJson({ ...exported, statuses: [...exported.statuses, qa] }),
		);
		// Core (ENG here) once had a "qa" status, now removed: its key is never used again.
		const removed = { ...qa, id: "home-eng/qa", teamId: "home-eng", name: "QA", removedAt: 9 };
		const here = elsewhere({ statuses: [...defaultStatuses("home-eng", 1), removed] });
		const plan = await planImport(source, here, "home-eng", { keepTeams: true });
		expect(argsOf(plan.mutations, "status.create")).toMatchObject([
			{ teamId: "home-eng", key: "ready_for_qa", name: "Ready for QA" },
		]);

		// Once it is there, a second run adds nothing.
		const added = {
			...qa,
			id: "home-eng/ready_for_qa",
			teamId: "home-eng",
			key: "ready_for_qa",
		};
		const again = await planImport(
			source,
			elsewhere({ statuses: [...defaultStatuses("home-eng", 1), removed, added] }),
			"home-eng",
			{ keepTeams: true },
		);
		expect(argsOf(again.mutations, "status.create")).toEqual([]);
	});

	it("skips everything a second time", async () => {
		const { source } = readJsonImport(workspaceToJson(exported));
		const first = await planImport(source, elsewhere(), "home-eng");
		const ids = (name: "issue.create" | "comment.create" | "relation.create") =>
			argsOf(first.mutations, name).map((args) => args.id);
		const done = elsewhere({
			issues: new Map(ids("issue.create").map((id) => [id, issue({ id, teamId: "t", number: 1 })])),
			comments: new Map(ids("comment.create").map((id) => [id, { ...reply, id }])),
			relations: new Map(ids("relation.create").map((id) => [id, { ...blocks, id }])),
			// The first run made the project, so its updates are matched to it by name.
			projects: [{ ...launch, id: "home-launch" }],
			projectUpdates: new Map(
				argsOf(first.mutations, "projectUpdate.create").map((args) => [
					args.id,
					{ ...atRisk, id: args.id, projectId: "home-launch" },
				]),
			),
		});
		const again = await planImport(source, done, "home-eng");
		expect(again.mutations).toEqual([]);
		expect(again).toMatchObject({
			issues: 0,
			comments: 0,
			relations: 0,
			projectUpdates: 0,
			skipped: 5,
		});
	});

	it("reads an export from before project updates, and leaves out a health it does not know", () => {
		const doc = JSON.parse(workspaceToJson(exported));
		delete doc.projectUpdates;
		expect(readJsonImport(JSON.stringify(doc)).source.projects?.[0]?.updates).toEqual([]);

		doc.projectUpdates = [
			{ ...atRisk, id: "u2", health: "great" },
			{ ...atRisk, id: "u3", health: "off_track" },
		];
		expect(
			readJsonImport(JSON.stringify(doc)).source.projects?.[0]?.updates?.map(
				(update) => update.sourceId,
			),
		).toEqual(["track:u3"]);
	});

	it("reads an export from before relations, and leaves out what points outside the file", () => {
		const doc = JSON.parse(workspaceToJson({ ...exported, issues: [outageIssue], relations: [] }));
		delete doc.relations;
		const { source } = readJsonImport(JSON.stringify(doc));
		expect(source.relations).toEqual([]);
		expect(source.issues[0]).toMatchObject({ parentSourceId: null, reference: "OPS-4" });
	});

	it("reads exportedAt as z.iso.datetime with an offset does, not more or less", () => {
		const doc = JSON.parse(workspaceToJson(exported));
		// A source in the file makes exportedAt required, so a dropped one throws.
		const withSource = (exportedAt: string) =>
			JSON.stringify({
				...doc,
				exportedAt,
				sources: [
					{
						name: "Guard",
						product: "guard",
						teamId: "t1",
						lowestSeverity: "high",
						closeWhenCleared: false,
						linkOrigins: [],
						id: "src-1",
						assigneeId: null,
					},
				],
			});
		for (const refused of [
			"2026-02-30T10:00:00Z",
			"2026-03-31T10:00:00+0300",
			"2026-03-31T10:00:00+03",
			"2026-03-31 10:00:00Z",
		])
			expect(() => readJsonImport(withSource(refused)), refused).toThrow(
				"exportedAt is not as Track writes it",
			);
		// Ten decimals, as Zod takes them.
		expect(() => readJsonImport(withSource("2026-03-31T10:00:00.1234567890Z"))).not.toThrow();
	});

	it("says what is wrong with a file that is not an export", () => {
		expect(() => readJsonImport("{")).toThrow("not valid JSON");
		expect(() => readJsonImport('{"issues": []}')).toThrow("not a Gateweave Track export");
		expect(() =>
			readJsonImport(JSON.stringify({ format: "gateweave-track-export", version: 99 })),
		).toThrow("newer version");
		expect(() =>
			readJsonImport(JSON.stringify({ format: "gateweave-track-export", version: 1, teams: 3 })),
		).toThrow("teams is not as Track writes it");
	});

	it("notes that history stays behind", () => {
		const { notes } = readJsonImport(
			workspaceToJson({
				...exported,
				activities: [
					{
						id: "a1",
						issueId: "i1",
						actorId: "u1",
						change: { type: "status", from: "backlog", to: "done" },
						proposedBy: null,
						source: null,
						createdAt: 1,
						updatedAt: 1,
					},
				],
			}),
		);
		expect(notes).toEqual([expect.stringContaining("history stays behind")]);
	});

	it("brings archived issues along whole, and archives them once their rows are in", async () => {
		const old = issue({
			id: "i9",
			teamId: "t1",
			number: 9,
			title: "Old",
			description: "Kept on the server",
			status: "done",
			priority: 2,
			labelIds: ["l1"],
			createdAt: 5,
			archivedAt: 50,
		});
		// Archived where it was, but its status here is open: it cannot be archived.
		const reopened = issue({ id: "i8", teamId: "t1", number: 8, title: "Odd", archivedAt: 60 });
		const said: Comment = { ...reply, id: "c9", issueId: "i9", body: "Shipped long ago." };
		const related: IssueRelation = { ...blocks, id: "r9", issueId: "i9", relatedIssueId: "i1" };
		const { source, notes } = readJsonImport(
			workspaceToJson({
				...exported,
				// The replica's slim rows, as a browser holds them; the server's are whole.
				issues: [...exported.issues, { ...old, description: null }, reopened],
				relations: [blocks, related],
				archived: { issues: [old, reopened], comments: [said], activities: [] },
			}),
		);
		expect(notes).toEqual([]);
		expect(source.issues.find((each) => each.title === "Old")).toMatchObject({
			description: "Kept on the server",
			labels: ["Bug"],
			priority: 2,
			archived: true,
			comments: [expect.objectContaining({ body: "Shipped long ago." })],
		});
		expect(source.relations).toHaveLength(2);

		const plan = await planImport(source, elsewhere(), "home-eng");
		expect(plan).toMatchObject({ issues: 4, comments: 2, relations: 2, archived: 1 });
		const oldId = await importId("track:i9");
		// Last of all, after its comment and relation, as only a closed issue is archived.
		expect(plan.mutations.at(-1)).toEqual({
			name: "issue.archive",
			args: { id: oldId, archived: true },
		});
		expect(argsOf(plan.mutations, "issue.archive")).toHaveLength(1);
		expect(argsOf(plan.mutations, "issue.create").find((args) => args.id === oldId)).toMatchObject({
			status: "done",
			description: "Kept on the server",
		});
	});

	it("says which archived issues of an older export it leaves behind, as they are only slim", () => {
		const doc = JSON.parse(workspaceToJson(exported));
		doc.archivedIssues = [
			{
				id: "i9",
				key: "ENG-9",
				teamId: "t1",
				number: 9,
				title: "Old",
				status: "done",
				projectId: null,
				cycleId: null,
				parentId: null,
				estimate: null,
				archivedAt: 50,
			},
		];
		const { source, notes } = readJsonImport(JSON.stringify(doc));
		expect(source.issues.map((each) => each.title)).not.toContain("Old");
		expect(notes).toContainEqual(expect.stringContaining("1 archived issue stays behind"));
	});
});

it("a one-team export carries only that team's sources and signals", async () => {
	const sources = [eng, ops].map((t) => ({
		id: "source-" + t.id,
		teamId: t.id,
		name: t.name,
		product: "guard" as const,
		lowestSeverity: "high" as const,
		closeWhenCleared: false,
		linkOrigins: [],
		assigneeId: null,
		paused: false,
		lastHeardAt: null,
	}));
	const signals = sources.map((s) => ({
		id: "s" + s.id,
		sourceId: s.id,
		kind: "alert" as const,
		key: s.name,
		type: null,
		subject: null,
		severity: "high" as const,
		state: "open" as const,
		url: null,
		issueId: s.teamId === eng.id ? "i1" : "i2",
		reopens: 0,
		firstAt: 1,
		changedAt: 1,
		progress: null,
		startedAt: null,
		endedAt: null,
		executor: null,
		agentName: null,
		waitReason: null,
		waitDetail: null,
		lastContactAt: null,
		attemptNo: null,
		repository: null,
	}));
	const file = workspaceToJson({ ...exported, sources, signals }, ops.id);
	const { source } = readJsonImport(file);
	const plan = await planImport(source, elsewhere(), "home-eng", { keepTeams: true });
	const created = argsOf(plan.mutations, "team.create").find((t) => t.key === ops.key);
	expect(created).toBeDefined();
	expect(plan.sources).toMatchObject([
		{ source: { id: "source-t2", teamId: created?.id }, signals: [{ key: ops.name }] },
	]);
});

it("restores in source order with each source's signals in their file order", async () => {
	const doc = JSON.parse(workspaceToJson(exported));
	const settings = {
		teamId: eng.id,
		name: "Guard",
		product: "guard",
		linkOrigins: [],
		lowestSeverity: "high",
		closeWhenCleared: false,
		assigneeId: null,
	};
	doc.sources = [
		{ ...settings, id: "b" },
		{ ...settings, id: "a" },
	];
	doc.signals = ["a", "b", "a", "b"].map((sourceId, i) => ({
		sourceId,
		key: String(i),
		issueId: String(i),
		type: null,
		subject: null,
		severity: "high",
		state: "cleared",
		url: null,
		reopens: 0,
		firstAt: 1,
		changedAt: 1,
	}));
	doc.issues = doc.signals.map((row: { issueId: string }) => ({
		...doc.issues[0],
		id: row.issueId,
	}));
	const plan = await planImport(
		readJsonImport(JSON.stringify(doc)).source,
		elsewhere(),
		"home-eng",
	);
	expect(
		plan.sources.map(({ source, signals }) => [source.id, signals.map((row) => row.key)]),
	).toEqual([
		["b", ["1", "3"]],
		["a", ["0", "2"]],
	]);
});

it("a file from before sources imports the same issue mutations", async () => {
	const json = workspaceToJson(exported);
	const { sources, signals, ...older } = JSON.parse(json);
	expect(sources).toEqual([]);
	expect(signals).toEqual([]);
	const { source } = readJsonImport(JSON.stringify(older));
	const plan = await planImport(source, elsewhere(), "home-eng");
	expect(plan.issues).toBe(2);
	expect(plan.sources).toEqual([]);
	expect(argsOf(plan.mutations, "issue.create").map((issue) => issue.id)).toEqual(
		await Promise.all(["track:i1", "track:i2"].map(importId)),
	);
});

it("chooses the oldest duplicate JSON issue and the last matching CSV parent, and keeps both CSV rows", async () => {
	const doc = JSON.parse(workspaceToJson(exported));
	const first = doc.issues[0];
	doc.issues = [
		{ ...first, title: "Later", createdAt: 2 },
		{ ...first, title: "Earlier", createdAt: 1 },
	];
	const json = readJsonImport(JSON.stringify(doc)).source;
	const csv = readCsvImport(
		"Key,Title,Parent\nchild,Child,parent\nparent,First,\nparent,Last,",
	).source;
	for (const [source, titles] of [
		[json, ["Earlier"]],
		[csv, ["Last", "Child", "First"]],
	] as const) {
		const plan = await planImport(source, elsewhere(), "home-eng");
		expect(argsOf(plan.mutations, "issue.create").map((row) => row.title)).toEqual(titles);
	}
});

it("imports a real comment following a blank comment with the same id", async () => {
	const doc = JSON.parse(workspaceToJson(exported));
	doc.comments.unshift({ ...doc.comments[0], body: " " });
	const plan = await planImport(
		readJsonImport(JSON.stringify(doc)).source,
		elsewhere(),
		"home-eng",
	);
	expect(argsOf(plan.mutations, "comment.create").map((row) => row.body)).toEqual([
		"_Grace wrote in Acme:_\n\nOn it.",
	]);
});

it("imports an update after an omitted project's update with the same id", async () => {
	const doc = JSON.parse(workspaceToJson(exported));
	doc.projects.unshift({ ...doc.projects[0], id: "unused", name: "Unused" });
	doc.projectUpdates.unshift({ ...doc.projectUpdates[0], projectId: "unused" });
	const plan = await planImport(
		readJsonImport(JSON.stringify(doc)).source,
		elsewhere(),
		"home-eng",
	);
	expect(argsOf(plan.mutations, "projectUpdate.create").map((row) => row.body)).toEqual([
		"_Grace wrote in Acme:_\n\nThe outage slowed us down.",
	]);
});

it("submits a same-id relation after a no-op on an already related pair", async () => {
	const doc = JSON.parse(workspaceToJson(exported));
	const [relation] = doc.relations;
	doc.relations.push({ ...relation, id: "next" }, { ...relation, id: "next", type: "related" });
	const plan = await planImport(
		readJsonImport(JSON.stringify(doc)).source,
		elsewhere(),
		"home-eng",
	);
	expect(argsOf(plan.mutations, "relation.create").map((row) => [row.id, row.type])).toEqual(
		await Promise.all(
			doc.relations.map(async (r: { id: string; type: string }) => [
				await importId("track:" + r.id),
				r.type,
			]),
		),
	);
});

it("submits same-id comments oldest first when the file lists the newer one first", async () => {
	const doc = JSON.parse(workspaceToJson(exported));
	doc.comments.unshift({ ...doc.comments[0], body: "Follow-up", createdAt: 100 });
	const plan = await planImport(
		readJsonImport(JSON.stringify(doc)).source,
		elsewhere(),
		"home-eng",
	);
	expect(argsOf(plan.mutations, "comment.create").map((row) => row.body)).toEqual([
		"_Grace wrote in Acme:_\n\nOn it.",
		"_Grace wrote in Acme:_\n\nFollow-up",
	]);
});

it("submits repeated relations and project updates and gates source restore on issue creates", async () => {
	const doc = JSON.parse(workspaceToJson(exported));
	doc.relations.push({ ...doc.relations[0], type: "related" });
	doc.projectUpdates.push({ ...doc.projectUpdates[0], body: "Second" });
	doc.sources = [
		{
			id: "source",
			teamId: eng.id,
			name: "Guard",
			product: "guard",
			linkOrigins: [],
			lowestSeverity: "high",
			closeWhenCleared: false,
			assigneeId: null,
		},
	];
	const plan = await planImport(
		readJsonImport(JSON.stringify(doc)).source,
		elsewhere(),
		"home-eng",
	);
	expect(plan.repeatedNotes).toEqual([]);
	expect(argsOf(plan.mutations, "projectUpdate.create")).toHaveLength(2);
	expect(argsOf(plan.mutations, "relation.create")).toHaveLength(2);
	const comment = plan.mutations.find((m) => m.name === "comment.create");
	const issue = plan.mutations.find((m) => m.name === "issue.create");
	if (!comment || !issue) throw Error("Missing planned create");
	for (const [mutation, message, blocked] of [
		[comment, "Issue not found", false],
		[issue, "Issue id already exists", false],
		[issue, "Team not found", true],
	] as const) {
		const result: ImportProgress = { done: 1, total: 1, failed: [{ mutation, message }] };
		let called = false;
		await restoreImportSources(plan, result, async () => {
			called = true;
			return {
				ok: true,
				value: {
					restored: 1,
					bound: 0,
					dropped: 0,
					present: 0,
					otherTeam: 0,
					alreadyLinked: 0,
					overLimit: 0,
				},
			};
		});
		expect(called).toBe(!blocked);
		expect(result.sourceResult).toContain(
			blocked ? "refused changes are resolved" : "1 source restored",
		);
	}
});

describe("an export whose issues link attached files", () => {
	const file = (description: string) =>
		JSON.stringify({
			format: "gateweave-track-export",
			version: 1,
			teams: [{ id: "t1", key: "ENG", name: "Engineering" }],
			members: [],
			labels: [],
			projects: [],
			issues: [{ id: "i1", teamId: "t1", title: "Chairs", description }],
		});

	it("says that the files stay behind, and only then", () => {
		expect(readJsonImport(file("![a](/api/files/ws/0000/a.png)")).notes.join(" ")).toContain(
			"Attached files do not travel",
		);
		expect(readJsonImport(file("No files here")).notes).toEqual([]);
	});
});
