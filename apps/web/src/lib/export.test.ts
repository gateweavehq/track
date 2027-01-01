import {
	type Activity,
	type Comment,
	type Cycle,
	defaultStatuses,
	type Issue,
	type Label,
	type Member,
	type Project,
	type SyncedIssue,
	type Team,
	type WorkflowStatus,
} from "@gateweave/track-protocol";
import { describe, expect, it } from "vitest";
import {
	archivedInExport,
	archivedLeftOutNote,
	archivedNotListed,
	CSV_COLUMNS,
	type ExportSource,
	exportFileName,
	exportSourceFrom,
	issuesToCsv,
	workspaceToJson,
} from "./export";
import { readJsonImport } from "./import/json";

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
const bot: Member = { ...ada, id: "u2", name: "Bot", email: "bot@example.test", role: "agent" };

const bug: Label = { id: "l1", name: "Bug", color: "#ff0000", createdAt: 1, updatedAt: 1 };
const ui: Label = { id: "l2", name: "UI, web", color: "#00ff00", createdAt: 1, updatedAt: 1 };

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

const CREATED = Date.UTC(2026, 9, 30, 12, 30, 0);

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
		createdAt: CREATED,
		updatedAt: CREATED + 1000,
		archivedAt: null,
		intake: false,
		outboundExcluded: false,
		...overrides,
	};
}

function comment(id: string, issueId: string): Comment {
	return { id, issueId, authorId: "u1", body: `Comment ${id}`, createdAt: 1, updatedAt: 1 };
}

function activity(id: string, issueId: string): Activity {
	return {
		id,
		issueId,
		actorId: "u1",
		change: { type: "status", from: "backlog", to: "done" },
		proposedBy: null,
		source: null,
		createdAt: 1,
		updatedAt: 1,
	};
}

function cycle(id: string, teamId: string): Cycle {
	return {
		id,
		teamId,
		number: 1,
		name: null,
		startsOn: "2026-11-02",
		endsOn: "2026-11-15",
		completedAt: null,
		createdAt: 1,
		updatedAt: 1,
	};
}

function source(issues: SyncedIssue[], extra: Partial<ExportSource> = {}): ExportSource {
	return {
		workspace: { slug: "acme", name: "Acme" },
		teams: [ops, eng],
		statuses: [...defaultStatuses("t2", 1), ...defaultStatuses("t1", 1)],
		members: [ada, bot],
		labels: [bug, ui],
		projects: [launch],
		issues,
		comments: [],
		activities: [],
		relations: [],
		cycles: [],
		...extra,
	};
}

/** The CSV without its byte order mark, split into rows and cells (no quoting in these). */
function rows(csv: string): string[][] {
	return csv
		.replace(/^﻿/, "")
		.split("\r\n")
		.filter(Boolean)
		.map((row) => row.split(","));
}

describe("issuesToCsv", () => {
	it("starts with a byte order mark and the headers, and ends rows with CRLF", () => {
		const csv = issuesToCsv(source([issue({ id: "i1", teamId: "t1", number: 1 })]));
		expect(csv.startsWith("﻿")).toBe(true);
		expect(csv.slice(1).split("\r\n")[0]).toBe(
			"Key,Title,Description,Team,Status,Priority,Assignee,Creator,Project,Parent,Labels,Start date,Due date,Estimate,Created,Updated",
		);
		expect(csv.endsWith("\r\n")).toBe(true);
		expect(csv).not.toMatch(/[^\r]\n/);
		expect(CSV_COLUMNS).toHaveLength(16);
	});

	it("writes words for status and priority, emails for people, names for project and labels", () => {
		const csv = issuesToCsv(
			source([
				issue({
					id: "i1",
					teamId: "t1",
					number: 7,
					title: "Fix login",
					status: "in_progress",
					priority: 2,
					assigneeId: "u2",
					creatorId: "u1",
					projectId: "p1",
					cycleId: null,
					parentId: "i0",
					labelIds: ["l1", "l2"],
					startDate: "2026-11-01",
					dueDate: "2026-11-15",
					estimate: 5,
				}),
				// The parent is in another team, and still has its key.
				issue({ id: "i0", teamId: "t2", number: 3 }),
			]),
		);
		expect(csv.replace(/^﻿/, "").split("\r\n")[1]).toBe(
			'ENG-7,Fix login,,Engineering,In Progress,High,bot@example.test,ada@example.test,Launch,OPS-3,"Bug, UI, web",2026-11-01,2026-11-15,5,2026-10-30T12:30:00.000Z,2026-10-30T12:30:01.000Z',
		);
	});

	it("names an issue's status as its team does", () => {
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
		const statuses = [...defaultStatuses("t1", 1), qa];
		const csv = issuesToCsv(
			source([issue({ id: "i1", teamId: "t1", number: 1, status: "qa" })], { statuses }),
		);
		expect(rows(csv)[1]?.[4]).toBe("Ready for QA");
	});

	it("leaves empty fields empty", () => {
		const csv = issuesToCsv(source([issue({ id: "i1", teamId: "t1", number: 1 })]));
		const row = rows(csv)[1];
		expect(row?.slice(2)).toEqual([
			"",
			"Engineering",
			"Backlog",
			"No priority",
			"",
			"ada@example.test",
			"",
			"",
			"",
			"",
			"",
			"",
			"2026-10-30T12:30:00.000Z",
			"2026-10-30T12:30:01.000Z",
		]);
	});

	it("quotes fields with a comma, a quote or a line break, and doubles quotes", () => {
		const csv = issuesToCsv(
			source([
				issue({
					id: "i1",
					teamId: "t1",
					number: 1,
					title: 'Say "hi", then leave',
					description: "line one\nline two\r\nline three",
				}),
			]),
		);
		expect(csv).toContain('"Say ""hi"", then leave"');
		expect(csv).toContain('"line one\nline two\r\nline three"');
	});

	it("prefixes cells that a spreadsheet would run as a formula", () => {
		const cells = ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"];
		const csv = issuesToCsv(
			source(
				cells.map((title, index) =>
					issue({ id: `i${index}`, teamId: "t1", number: index + 1, title }),
				),
			),
		);
		expect(csv).toContain(",'=1+1,");
		expect(csv).toContain(",'+1,");
		expect(csv).toContain(",'-1,");
		expect(csv).toContain(",'@SUM(A1),");
		expect(csv).toContain(",'\tx,");
		// A CR makes the field quoted as well.
		expect(csv).toContain(',"\'\rx",');
		// Text that merely contains such a character is left alone.
		const plain = issuesToCsv(
			source([issue({ id: "i1", teamId: "t1", number: 1, title: "a=b - c @d" })]),
		);
		expect(plain).toContain(",a=b - c @d,");
	});

	it("orders by team, then by issue number", () => {
		const csv = issuesToCsv(
			source([
				issue({ id: "a", teamId: "t2", number: 1 }),
				issue({ id: "b", teamId: "t1", number: 10 }),
				issue({ id: "c", teamId: "t1", number: 2 }),
			]),
		);
		expect(rows(csv).map((row) => row[0])).toEqual(["Key", "ENG-2", "ENG-10", "OPS-1"]);
	});

	it("exports only one team's issues when asked", () => {
		const csv = issuesToCsv(
			source([
				issue({ id: "a", teamId: "t2", number: 1 }),
				issue({ id: "b", teamId: "t1", number: 1 }),
			]),
			"t2",
		);
		expect(rows(csv).map((row) => row[0])).toEqual(["Key", "OPS-1"]);
	});

	it("has only the header for a workspace without issues", () => {
		expect(rows(issuesToCsv(source([])))).toHaveLength(1);
	});

	it("lists archived issues last, whole, as the server sent them", () => {
		const old = issue({
			id: "a",
			teamId: "t1",
			number: 1,
			title: "Old",
			status: "done",
			description: "Kept on the server",
			priority: 2,
			assigneeId: "u2",
			projectId: "p1",
			labelIds: ["l1"],
			estimate: 3,
			archivedAt: CREATED,
		});
		const csv = issuesToCsv(
			source([{ ...old, description: null }, issue({ id: "b", teamId: "t1", number: 2 })], {
				archived: { issues: [old], comments: [], activities: [] },
			}),
		);
		expect(rows(csv).slice(1)).toEqual([
			expect.arrayContaining(["ENG-2", "Title"]),
			[
				"ENG-1",
				"Old",
				"Kept on the server",
				"Engineering",
				"Done",
				"High",
				"bot@example.test",
				"ada@example.test",
				"Launch",
				"",
				"Bug",
				"",
				"",
				"3",
				"2026-10-30T12:30:00.000Z",
				"2026-10-30T12:30:01.000Z",
			],
		]);
	});

	it("leaves archived issues out when the server did not send them", () => {
		const old = issue({ id: "a", teamId: "t1", number: 1, status: "done", archivedAt: CREATED });
		const csv = issuesToCsv(source([old, issue({ id: "b", teamId: "t1", number: 2 })]));
		expect(rows(csv).map((row) => row[0])).toEqual(["Key", "ENG-2"]);
	});
});

describe("workspaceToJson", () => {
	const issues = [
		issue({ id: "a", teamId: "t2", number: 1, title: "Ops issue" }),
		issue({ id: "b", teamId: "t1", number: 1, title: "Eng issue", labelIds: ["l1"] }),
	];
	const full = source(issues, {
		comments: [comment("c1", "a"), comment("c2", "b")],
		activities: [activity("x1", "a"), activity("x2", "b")],
		cycles: [cycle("cy2", "t2"), cycle("cy1", "t1")],
		relations: [
			{
				id: "r1",
				type: "blocks",
				issueId: "a",
				relatedIssueId: "b",
				creatorId: "u1",
				createdAt: 1,
			},
		],
	});

	it("keeps a reversal linked to its original activity and omits replica write versions", () => {
		const original: Activity = {
			...activity("original", "a"),
			change: { type: "estimate", from: null, to: 5 },
			undoUntil: 10,
		};
		const reversal: Activity = {
			...activity("reversal", "a"),
			change: { type: "estimate", from: 5, to: null },
			undoOfActivityId: original.id,
			createdAt: 2,
		};
		const localIssues = issues.map((issue) => ({
			...issue,
			undoFieldVersions: { estimate: 5, title: 7 },
		}));
		const content = workspaceToJson(
			source(localIssues, { activities: [{ ...original, undoVersion: 5 }, reversal] }),
		);
		expect(JSON.parse(content).activities).toEqual([original, reversal]);
		expect(content).not.toContain("undoFieldVersions");
	});

	it("leaves every intake property out, the legacy key shape included", () => {
		const legacy = {
			...eng,
			intakeForm: true,
			intakeEmail: true,
			intakeFollowers: ["user-follows"],
			// A row persisted before the keys left the protocol could still carry them.
			intakeFormKey: "f".repeat(32),
			intakeEmailKey: "e".repeat(16),
			intakeFormKeyHash: "h".repeat(64),
			intakeEmailKeyHash: "i".repeat(64),
		} as typeof eng;
		const shared = source(issues, { teams: [legacy, ops] });
		const text = workspaceToJson(shared);
		expect(text).not.toContain("f".repeat(32));
		expect(text).not.toContain("e".repeat(16));
		for (const property of [
			"intakeForm",
			"intakeEmail",
			"intakeFormKey",
			"intakeEmailKey",
			"intakeFormKeyHash",
			"intakeEmailKeyHash",
			"intakeFollowers",
		]) {
			expect(JSON.parse(text).teams[0]).not.toHaveProperty(property);
		}
		// The team's portable fields travel as before.
		expect(JSON.parse(text).teams[0]).toMatchObject({ id: "t1", key: "ENG", name: "Engineering" });
	});

	it("carries status boards only in a whole-workspace export, never in a team's", () => {
		const boards = [
			{
				key: "nightly",
				lang: "tr" as const,
				title: "Nightly import",
				asOf: 1,
				sections: [{ title: "Steps", rows: [{ state: "ok" as const, title: "r" }] }],
				updatedAt: 1,
			},
		];
		const withBoards = { ...full, statusBoards: boards };
		const whole = JSON.parse(workspaceToJson(withBoards));
		expect(whole.statusBoards).toEqual(boards);
		expect(readJsonImport(workspaceToJson(withBoards)).source.statusBoards).toEqual(boards);
		const oneTeam = JSON.parse(workspaceToJson(withBoards, "t1"));
		expect(oneTeam).not.toHaveProperty("statusBoards");
	});

	it("is a tab-indented document of the protocol's shapes", () => {
		const text = workspaceToJson(full, null, new Date("2026-10-30T13:00:00Z"));
		expect(text).toContain('\n\t"format": "gateweave-track-export"');
		const doc = JSON.parse(text);
		expect(doc).toMatchObject({
			format: "gateweave-track-export",
			version: 1,
			exportedAt: "2026-10-30T13:00:00.000Z",
			workspace: { slug: "acme", name: "Acme" },
		});
		expect(doc.teams.map((team: Team) => team.key)).toEqual(["ENG", "OPS"]);
		// By team, each in its workflow order.
		expect(doc.statuses.map((status: WorkflowStatus) => status.id)).toEqual([
			...defaultStatuses("t1", 1).map((status) => status.id),
			...defaultStatuses("t2", 1).map((status) => status.id),
		]);
		expect(doc.members).toEqual([
			{ id: "u1", name: "Ada", email: "ada@example.test", role: "owner" },
			{ id: "u2", name: "Bot", email: "bot@example.test", role: "agent" },
		]);
		expect(doc.labels).toHaveLength(2);
		expect(doc.projects).toHaveLength(1);
		// By team, like the issues.
		expect(doc.cycles.map((item: Cycle) => item.id)).toEqual(["cy1", "cy2"]);
		expect(doc.issues.map((item: { key: string }) => item.key)).toEqual(["ENG-1", "OPS-1"]);
		expect(doc.issues[0]).toMatchObject({ id: "b", labelIds: ["l1"], status: "backlog" });
		expect(doc.comments).toHaveLength(2);
		expect(doc.activities).toHaveLength(2);
		expect(doc.relations).toMatchObject([{ id: "r1", type: "blocks" }]);
		expect(doc).not.toHaveProperty("proposals");
	});

	it("keeps every team, member, label and project but only one team's issues and their rows", () => {
		const doc = JSON.parse(workspaceToJson(full, "t1"));
		expect(doc.cycles.map((item: Cycle) => item.id)).toEqual(["cy1"]);
		expect(doc.statuses.every((status: WorkflowStatus) => status.teamId === "t1")).toBe(true);
		expect(doc.teams).toHaveLength(2);
		expect(doc.members).toHaveLength(2);
		expect(doc.labels).toHaveLength(2);
		expect(doc.projects).toHaveLength(1);
		expect(doc.issues.map((item: Issue) => item.id)).toEqual(["b"]);
		expect(doc.comments.map((item: Comment) => item.id)).toEqual(["c2"]);
		expect(doc.activities.map((item: Activity) => item.id)).toEqual(["x2"]);
		// The relation reaches an issue of another team, which the file does not hold.
		expect(doc.relations).toEqual([]);
	});

	const old = issue({
		id: "z",
		teamId: "t1",
		number: 7,
		title: "Old",
		status: "done",
		description: "Kept on the server",
		labelIds: ["l1"],
		archivedAt: CREATED,
	});
	// The replica holds it slim, without its comments and history; the server has them.
	const slim = {
		id: "z",
		teamId: "t1",
		number: 7,
		title: "Old",
		status: "done",
		projectId: null,
		cycleId: null,
		parentId: null,
		estimate: null,
		outboundExcluded: false,
		archivedAt: CREATED,
	};

	it("lists archived issues apart, whole, with their comments and history", () => {
		const doc = JSON.parse(
			workspaceToJson(
				source([...issues, slim], {
					...full,
					issues: [...issues, slim],
					archived: {
						issues: [old],
						comments: [comment("c9", "z")],
						activities: [activity("x9", "z")],
					},
				}),
			),
		);
		expect(doc.issues.map((item: Issue) => item.id)).toEqual(["b", "a"]);
		expect(doc.archivedIssues).toEqual([{ ...old, key: "ENG-7" }]);
		expect(doc.comments.map((item: Comment) => item.id)).toEqual(["c1", "c2", "c9"]);
		expect(doc.activities.map((item: Activity) => item.id)).toEqual(["x1", "x2", "x9"]);
		expect(doc.notes).toEqual([]);
		expect(archivedInExport(source([...issues, slim]))).toBe(1);
		expect(archivedInExport(source([...issues, slim]), "t2")).toBe(0);
	});

	it("takes the server's word for which issues are archived, and holds each once", () => {
		// Archived on the server a moment ago; the replica has not heard yet.
		const doc = JSON.parse(
			workspaceToJson(
				source([...issues, { ...old, archivedAt: null }], {
					archived: { issues: [old], comments: [], activities: [] },
				}),
			),
		);
		expect(doc.issues.map((item: Issue) => item.id)).toEqual(["b", "a"]);
		expect(doc.archivedIssues.map((item: Issue) => item.id)).toEqual(["z"]);
	});

	it("exports an issue the server restored while the replica held it archived", () => {
		// The replica still holds it slim; the server's archive no longer lists it.
		const local = source([...issues, slim]);
		const listed = { issues: [], comments: [], activities: [] };
		expect(archivedNotListed(local, listed)).toEqual(["z"]);
		expect(archivedNotListed(local, listed, "t2")).toEqual([]);
		expect(archivedNotListed(local, { ...listed, issues: [old] })).toEqual([]);

		const restored = { ...old, archivedAt: null };
		const exported = source([...issues, slim], {
			archived: listed,
			restored: { issues: [restored], comments: [comment("c9", "z")], activities: [] },
		});
		const doc = JSON.parse(workspaceToJson(exported));
		expect(doc.issues.map((item: Issue) => item.id)).toEqual(["b", "z", "a"]);
		expect(doc.issues[1]).toMatchObject({ description: "Kept on the server", key: "ENG-7" });
		expect(doc.archivedIssues).toEqual([]);
		expect(doc.comments.map((item: Comment) => item.id)).toContain("c9");
		expect(doc.notes).toEqual([]);
		expect(issuesToCsv(exported)).toContain("ENG-7,Old,Kept on the server");

		// Once the replica has heard, its own row is the one exported, once.
		const heard = source([...issues, { ...restored, title: "Newer" }], {
			archived: listed,
			restored: { issues: [restored], comments: [], activities: [] },
		});
		const again = JSON.parse(workspaceToJson(heard));
		expect(again.issues.filter((item: Issue) => item.id === "z")).toMatchObject([
			{ title: "Newer" },
		]);
	});

	it("says how many archived issues it left out without the server", () => {
		const doc = JSON.parse(workspaceToJson(source([...issues, slim]), "t1"));
		expect(doc.issues.map((item: Issue) => item.id)).toEqual(["b"]);
		expect(doc.archivedIssues).toEqual([]);
		expect(doc.notes).toEqual([archivedLeftOutNote(1)]);
		expect(archivedLeftOutNote(1)).toContain("1 archived issue is not in this export");
		// Another team's archived issue is not this export's to mention.
		expect(JSON.parse(workspaceToJson(source([...issues, slim]), "t2")).notes).toEqual([]);
		// Without archived issues there is nothing to say.
		expect(JSON.parse(workspaceToJson(full))).toMatchObject({ archivedIssues: [], notes: [] });
	});
});

describe("protected omission", () => {
	const feedback = issue({
		id: "fb",
		teamId: "t1",
		number: 5,
		title: "Respondent words that must not travel",
		description: "what the respondent wrote",
		intake: true,
	});
	const ordinary = issue({ id: "ok", teamId: "t1", number: 6, title: "Ordinary", parentId: "fb" });
	const classified = (extra: Partial<ExportSource> = {}) =>
		source([feedback, ordinary], {
			comments: [comment("cf", "fb"), comment("co", "ok")],
			activities: [activity("af", "fb"), activity("ao", "ok")],
			relations: [
				{
					id: "rf",
					type: "blocks",
					issueId: "fb",
					relatedIssueId: "ok",
					creatorId: "u1",
					createdAt: 1,
				},
			],
			protectedIssueIds: new Set(["fb"]),
			...extra,
		});

	it("leaves a protected active issue out of both formats, with everything of it", () => {
		const doc = JSON.parse(workspaceToJson(classified()));
		expect(doc.issues.map((item: Issue) => item.id)).toEqual(["ok"]);
		expect(doc.comments.map((item: Comment) => item.id)).toEqual(["co"]);
		expect(doc.activities.map((item: Activity) => item.id)).toEqual(["ao"]);
		expect(doc.relations).toEqual([]);
		const text = workspaceToJson(classified());
		expect(text).not.toContain("Respondent words");
		expect(text).not.toContain('"fb"');
		// The omission is reported as counts, never by key or title.
		expect(doc.notes).toHaveLength(1);
		expect(doc.notes[0]).toContain("1 protected issue");
		expect(doc.notes[0]).toContain("1 comment");
		expect(doc.notes[0]).toContain("1 history entry");
		expect(doc.notes[0]).toContain("1 relation");
		expect(doc.notes[0]).not.toContain("ENG-5");
		expect(doc.notes[0]).not.toContain("Respondent");
		const csv = issuesToCsv(classified());
		expect(csv).not.toContain("ENG-5");
		expect(csv).toContain("ENG-6");
	});

	it("keeps the same project's updates and the ordinary rows of a mixed selection", () => {
		const update = {
			id: "pu1",
			projectId: "p1",
			authorId: "u1",
			body: "on track",
			health: "on_track" as const,
			createdAt: 1,
			updatedAt: 1,
		};
		const doc = JSON.parse(workspaceToJson(classified({ projectUpdates: [update] })));
		expect(doc.projectUpdates).toEqual([update]);
		expect(doc.projects).toHaveLength(1);
	});

	it("blanks an ordinary issue's parent reference to a protected one in both formats", () => {
		const doc = JSON.parse(workspaceToJson(classified()));
		expect(doc.issues[0]).toMatchObject({ id: "ok", parentId: null });
		const parentless = rows(issuesToCsv(classified()));
		const row = parentless.find((cells) => cells[0] === "ENG-6");
		// The Parent column, tenth of sixteen.
		expect(row?.[9]).toBe("");
	});

	it("leaves a protected archived issue out, slim or whole", () => {
		const old = { ...feedback, status: "done", archivedAt: CREATED };
		const slim = {
			id: "fb",
			teamId: "t1",
			number: 5,
			title: "Respondent words that must not travel",
			status: "done",
			projectId: null,
			cycleId: null,
			parentId: null,
			estimate: null,
			outboundExcluded: false,
			archivedAt: CREATED,
		};
		const shared = source([slim, ordinary], {
			archived: {
				issues: [old],
				comments: [comment("cz", "fb")],
				activities: [activity("az", "fb")],
			},
			protectedIssueIds: new Set(["fb"]),
		});
		const doc = JSON.parse(workspaceToJson(shared));
		expect(doc.archivedIssues).toEqual([]);
		expect(doc.comments.map((item: Comment) => item.id)).not.toContain("cz");
		expect(doc.activities.map((item: Activity) => item.id)).not.toContain("az");
		expect(doc.notes[0]).toContain("1 protected issue");
		expect(JSON.stringify(doc)).not.toContain("Respondent words");
		expect(issuesToCsv(shared)).not.toContain("ENG-5");
	});

	it("omits a signal filed under a protected issue and keeps one under an ordinary one", () => {
		const base = {
			sourceId: "s1",
			kind: "alert" as const,
			key: "k",
			type: null,
			subject: null,
			severity: "high" as const,
			state: "open" as const,
			url: null,
			reopens: 0,
			firstAt: 1,
			changedAt: 1,
		};
		const signals = [
			{ id: "sig-f", ...base, issueId: "fb" },
			{ id: "sig-o", ...base, issueId: "ok" },
		];
		const shared = classified({
			signals: signals as never,
			sources: [
				{
					id: "s1",
					teamId: "t1",
					name: "Probe",
					product: "ci",
					linkOrigins: [],
					key: null,
					lowestSeverity: "high",
					closeWhenCleared: false,
					assigneeId: null,
					createdAt: 1,
					updatedAt: 1,
				} as never,
			],
		});
		const doc = JSON.parse(workspaceToJson(shared));
		// The portable shape carries no row id: the ordinary issue's reference stays, the
		// protected one's signal is not in the file at all.
		expect(doc.signals.map((signal: { issueId: string | null }) => signal.issueId)).toEqual(["ok"]);
		expect(doc.notes[0]).toContain("1 signal");
	});

	it("is byte-compatible with the unprotected export when nothing is protected", () => {
		const rows_ = [feedback, ordinary];
		const extra: Partial<ExportSource> = {
			comments: [comment("cf", "fb"), comment("co", "ok")],
			activities: [activity("af", "fb")],
			relations: [
				{
					id: "rf",
					type: "blocks",
					issueId: "fb",
					relatedIssueId: "ok",
					creatorId: "u1",
					createdAt: 1,
				},
			],
		};
		const plain = source(rows_, extra);
		const emptySet = source(rows_, { ...extra, protectedIssueIds: new Set() });
		expect(workspaceToJson(emptySet, null, new Date("2026-10-30T13:00:00Z"))).toBe(
			workspaceToJson(plain, null, new Date("2026-10-30T13:00:00Z")),
		);
		expect(issuesToCsv(emptySet)).toBe(issuesToCsv(plain));
		// Nothing protected means no omission note, and the parent reference survives.
		const doc = JSON.parse(workspaceToJson(plain));
		expect(doc.notes).toEqual([]);
		expect(doc.issues.find((item: Issue) => item.id === "ok")).toMatchObject({ parentId: "fb" });
	});

	it("counts a slim protected row once when offline, outside the unavailable-archive count", () => {
		// No `archived` object: the export is offline. The replica holds the protected issue
		// slim, next to one ordinary archived issue.
		const slimProtected = {
			id: "fb",
			teamId: "t1",
			number: 5,
			title: "Respondent words",
			status: "done",
			projectId: null,
			cycleId: null,
			parentId: null,
			estimate: null,
			outboundExcluded: false,
			archivedAt: CREATED,
		};
		const slimOrdinary = { ...slimProtected, id: "zz", number: 8, title: "Ordinary old" };
		const shared = source([slimProtected, slimOrdinary, ordinary], {
			protectedIssueIds: new Set(["fb"]),
		});
		const doc = JSON.parse(workspaceToJson(shared));
		expect(doc.notes).toHaveLength(2);
		const omission = doc.notes.find((note: string) => note.includes("protected"));
		expect(omission).toContain("1 protected issue");
		// The ordinary archived row alone is unavailable offline; the protected one is not
		// counted there, and the note does not promise it online.
		expect(doc.notes).toContain(archivedLeftOutNote(1));
		expect(archivedInExport(shared)).toBe(1);
		// Nothing of the slim row's identity travels.
		expect(JSON.stringify(doc)).not.toContain('"fb"');
	});

	it("drops an ordinary issue's structured references to a protected one, keeping other history", () => {
		const parented: Activity = {
			...activity("ap", "ok"),
			change: { type: "parent", from: null, to: "fb" },
		};
		const unparented: Activity = {
			...activity("au", "ok"),
			change: { type: "parent", from: "fb", to: null },
		};
		const related: Activity = {
			...activity("ar", "ok"),
			change: { type: "relation", kind: "blocks", issueId: "fb", added: true },
		};
		const unrelated: Activity = {
			...activity("ax", "ok"),
			change: { type: "status", from: "backlog", to: "done" },
		};
		const shared = source([feedback, ordinary], {
			activities: [parented, unparented, related, unrelated],
			protectedIssueIds: new Set(["fb"]),
		});
		const doc = JSON.parse(workspaceToJson(shared));
		expect(doc.activities.map((item: Activity) => item.id)).toEqual(["ax"]);
		expect(doc.notes[0]).toContain("3 history entries");
		// The protected id is nowhere: not in a kept entry, not in a dropped one.
		expect(JSON.stringify(doc)).not.toContain('"fb"');
		// A relation to an ordinary issue is ordinary history, and stays.
		const other = issue({ id: "o2", teamId: "t1", number: 7 });
		const fine: Activity = {
			...activity("ay", "ok"),
			change: { type: "relation", kind: "blocks", issueId: "o2", added: true },
		};
		const kept = JSON.parse(
			workspaceToJson(
				source([feedback, ordinary, other], {
					activities: [fine],
					protectedIssueIds: new Set(["fb"]),
				}),
			),
		);
		expect(kept.activities.map((item: Activity) => item.id)).toEqual(["ay"]);
	});

	it("omits nothing the slice does not hold, even of a protected issue", () => {
		// The protected issue is in another team: a one-team export does not count it.
		const other = issue({ id: "fx", teamId: "t2", number: 9 });
		const doc = JSON.parse(
			workspaceToJson(source([ordinary, other], { protectedIssueIds: new Set(["fx"]) }), "t1"),
		);
		expect(doc.notes).toEqual([]);
	});

	it("notes a cross-team history reference without saying zero protected issues", () => {
		// The protected issue belongs to another team, so the one-team export holds no protected
		// issue at all — yet an ordinary issue's history names it, and the note must say so
		// without a "0 protected issues" count.
		const foreign = issue({ id: "fx", teamId: "t2", number: 9 });
		const plain = issue({ id: "ok2", teamId: "t1", number: 6, title: "Ordinary" });
		const parented: Activity = {
			...activity("ap", "ok2"),
			change: { type: "parent", from: null, to: "fx" },
		};
		const related: Activity = {
			...activity("ar", "ok2"),
			change: { type: "relation", kind: "blocks", issueId: "fx", added: true },
		};
		const doc = JSON.parse(
			workspaceToJson(
				source([plain, foreign], {
					activities: [parented, related],
					protectedIssueIds: new Set(["fx"]),
				}),
				"t1",
			),
		);
		expect(doc.activities).toEqual([]);
		expect(doc.notes).toHaveLength(1);
		expect(doc.notes[0]).toContain("2 history entries");
		expect(doc.notes[0]).not.toContain("0 protected");
		expect(doc.notes[0]).not.toContain("protected issue");
		expect(JSON.stringify(doc)).not.toContain('"fx"');
	});
});

describe("exportFileName", () => {
	it("names the workspace, the team if any, and the day", () => {
		expect(exportFileName("acme", null, "2026-10-30", "csv")).toBe("acme-2026-10-30.csv");
		expect(exportFileName("acme", "ENG", "2026-10-30", "json")).toBe("acme-eng-2026-10-30.json");
	});
});

describe("exportSourceFrom", () => {
	it("derives the protected set from the replica's own classification, slim rows included", () => {
		const protectedActive = issue({ id: "pa", teamId: "t1", number: 5, outboundExcluded: true });
		const ordinary = issue({ id: "pb", teamId: "t1", number: 6 });
		const slimProtected: SyncedIssue = {
			id: "pz",
			teamId: "t1",
			number: 7,
			title: "Protected old",
			status: "done",
			projectId: null,
			cycleId: null,
			parentId: null,
			estimate: null,
			outboundExcluded: true,
			archivedAt: CREATED,
		};
		const maps = {
			teams: new Map([[eng.id, eng]]),
			statuses: new Map(),
			issues: new Map<string, SyncedIssue>([
				[protectedActive.id, protectedActive],
				[ordinary.id, ordinary],
				[slimProtected.id, slimProtected],
			]),
			activeIssues: new Map([
				[protectedActive.id, protectedActive],
				[ordinary.id, ordinary],
			]),
			labels: new Map(),
			projects: new Map(),
			projectUpdates: new Map(),
			cycles: new Map(),
			comments: new Map(),
			activities: new Map(),
			proposals: new Map(),
			relations: new Map(),
			views: new Map(),
			templates: new Map(),
			members: new Map(),
			subscriptions: new Map(),
			inbox: new Map(),
			pullRequests: new Map(),
			sources: new Map(),
			signals: new Map(),
			rules: new Map(),
			ruleLogs: new Map(),
		};
		const state = { version: 1, ...maps, ops: [] } as unknown as Parameters<
			typeof exportSourceFrom
		>[0];
		const exported = exportSourceFrom(state, { slug: "acme", name: "Acme" });
		expect(exported.protectedIssueIds).toEqual(new Set(["pa", "pz"]));
		// End to end through the serializer: the active protected issue is omitted.
		const doc = JSON.parse(workspaceToJson(exported));
		expect(doc.issues.map((item: Issue) => item.id)).toEqual(["pb"]);
		expect(doc.notes.some((note: string) => note.includes("protected"))).toBe(true);
	});
});
