import {
	type ActiveIssue,
	type Entities,
	type EntityName,
	isActiveIssue,
	type Mutation,
	type Op,
	type Snapshot,
} from "@gateweave/track-protocol";
import { applyOptimistic } from "./optimistic";

/** What the UI reads: the server's state with this device's unconfirmed mutations applied. */
export interface SyncState {
	/** Highest server version reflected in this state. */
	readonly version: number;
	readonly teams: ReadonlyMap<string, Entities["team"]>;
	/** Every team's statuses, removed ones included, so history still names them. */
	readonly statuses: ReadonlyMap<string, Entities["status"]>;
	/**
	 * Every issue, archived ones included, so links, search and progress still find them. An
	 * archived issue is a slim row (`ArchivedIssue`): its details, comments, history, proposals
	 * and pull requests stay on the server.
	 */
	readonly issues: ReadonlyMap<string, Entities["issue"]>;
	/**
	 * The issues that are not archived, whole: what lists, boards and calendars go through. A team
	 * that archives a lot keeps its archive out of their way, and a change to an archived issue
	 * leaves this map, and the selectors over it, as they were.
	 */
	readonly activeIssues: ReadonlyMap<string, ActiveIssue>;
	readonly labels: ReadonlyMap<string, Entities["label"]>;
	readonly projects: ReadonlyMap<string, Entities["project"]>;
	readonly projectUpdates: ReadonlyMap<string, Entities["projectUpdate"]>;
	readonly cycles: ReadonlyMap<string, Entities["cycle"]>;
	readonly comments: ReadonlyMap<string, Entities["comment"]>;
	readonly activities: ReadonlyMap<string, Entities["activity"]>;
	/** Agents' open proposals. */
	readonly proposals: ReadonlyMap<string, Entities["proposal"]>;
	readonly relations: ReadonlyMap<string, Entities["relation"]>;
	readonly views: ReadonlyMap<string, Entities["view"]>;
	readonly templates: ReadonlyMap<string, Entities["template"]>;
	readonly members: ReadonlyMap<string, Entities["member"]>;
	/** This member's own subscriptions and inbox, by id. Nobody else's reach the replica. */
	readonly subscriptions: ReadonlyMap<string, Entities["subscription"]>;
	readonly inbox: ReadonlyMap<string, Entities["inbox"]>;
	/** Pull requests on GitHub that mention a live issue. */
	readonly pullRequests: ReadonlyMap<string, Entities["pullRequest"]>;
	readonly sources: ReadonlyMap<string, Entities["source"]>;
	readonly signals: ReadonlyMap<string, Entities["signal"]>;
	readonly rules: ReadonlyMap<string, Entities["rule"]>;
	readonly ruleLogs: ReadonlyMap<string, Entities["ruleLog"]>;
}

/**
 * Server versions `from` through `to` and the ops among them for this member, as a `delta`
 * message carries them. Other members' private ops are left out, so there can be fewer ops than
 * versions.
 */
export interface Delta {
	from: number;
	to: number;
	ops: readonly Op[];
}

/** A mutation made on this device that the server has not confirmed yet. */
export interface PendingMutation {
	id: string;
	mutation: Mutation;
	/** Client time the mutation was made. Optimistic rows use it as their timestamp. */
	createdAt: number;
	/** A legacy payload still goes to the server, but cannot be replayed by this build. */
	predict?: false;
}

type Tables = { readonly [E in EntityName]: ReadonlyMap<string, Entities[E]> };

const EMPTY: Tables = {
	team: new Map(),
	status: new Map(),
	issue: new Map(),
	label: new Map(),
	project: new Map(),
	projectUpdate: new Map(),
	cycle: new Map(),
	comment: new Map(),
	activity: new Map(),
	proposal: new Map(),
	relation: new Map(),
	view: new Map(),
	template: new Map(),
	member: new Map(),
	subscription: new Map(),
	inbox: new Map(),
	pullRequest: new Map(),
	source: new Map(),
	signal: new Map(),
	rule: new Map(),
	ruleLog: new Map(),
};

/**
 * Copy-on-write view over a set of tables. A table is copied on its first write, so tables that
 * are not touched keep their identity and memoized selectors over them stay valid.
 */
export class Draft {
	readonly #tables: { [E in EntityName]: ReadonlyMap<string, Entities[E]> };
	readonly #copied = new Set<EntityName>();

	constructor(base: Tables) {
		this.#tables = { ...base };
	}

	get<E extends EntityName>(entity: E, id: string): Entities[E] | undefined {
		return this.#tables[entity].get(id);
	}

	values<E extends EntityName>(entity: E): IterableIterator<Entities[E]> {
		return this.#tables[entity].values();
	}

	put<E extends EntityName>(entity: E, row: Entities[E]): void {
		this.#writable(entity).set(row.id, row);
	}

	delete(entity: EntityName, id: string): void {
		if (this.#tables[entity].has(id)) this.#writable(entity).delete(id);
	}

	finish(): Tables {
		return { ...this.#tables };
	}

	#writable<E extends EntityName>(entity: E): Map<string, Entities[E]> {
		if (!this.#copied.has(entity)) {
			this.#copied.add(entity);
			(this.#tables as Record<EntityName, unknown>)[entity] = new Map(this.#tables[entity]);
		}
		return this.#tables[entity] as Map<string, Entities[E]>;
	}
}

/**
 * The client's copy of a workspace. Holds the confirmed server state and the pending mutations,
 * and derives the visible state by replaying pending mutations on top of the confirmed state
 * whenever either changes. Server results therefore always win, and a rejected mutation simply
 * stops being replayed.
 */
export class Replica {
	#confirmed: Tables = EMPTY;
	#version = 0;
	#hasData = false;
	#pending: PendingMutation[] = [];
	#state: SyncState = toState(EMPTY, 0, new Map());
	/** The state is out of date and is rebuilt when next read. */
	#stale = false;
	readonly #listeners = new Set<() => void>();

	constructor(private readonly userId: string) {}

	get version(): number {
		return this.#version;
	}

	/** True once the replica holds server data, from storage or from a snapshot. */
	get hasData(): boolean {
		return this.#hasData;
	}

	get pending(): readonly PendingMutation[] {
		return this.#pending;
	}

	/**
	 * The visible state. It is rebuilt when read after a change, not on every change: a burst of
	 * changes, such as a server answering a thousand mutations, replays the pending ones once
	 * per read rather than once per answer.
	 */
	getState = (): SyncState => {
		if (this.#stale) this.#build();
		return this.#state;
	};

	/**
	 * The issues that are not archived, kept as the same map while they are the same rows: an
	 * edit to an archived issue changes the issues table, and nothing the lists read.
	 */
	#activeIssues(issues: Tables["issue"]): SyncState["activeIssues"] {
		const last = this.#state;
		if (issues === last.issues) return last.activeIssues;
		const active = new Map<string, ActiveIssue>();
		let same = true;
		for (const issue of issues.values()) {
			if (!isActiveIssue(issue)) continue;
			active.set(issue.id, issue);
			if (same && last.activeIssues.get(issue.id) !== issue) same = false;
		}
		return same && active.size === last.activeIssues.size ? last.activeIssues : active;
	}

	subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	};

	/**
	 * Replaces the confirmed state with a snapshot. With `onlyIfNewer`, an older or equal snapshot
	 * is ignored, which is what callers loading from shared storage want.
	 */
	reset(snapshot: Snapshot, { onlyIfNewer = false } = {}): void {
		if (onlyIfNewer && this.#hasData && snapshot.version <= this.#version) return;
		this.#confirmed = {
			team: new Map(snapshot.teams.map((row) => [row.id, row])),
			status: new Map(snapshot.statuses.map((row) => [row.id, row])),
			issue: new Map(snapshot.issues.map((row) => [row.id, row])),
			label: new Map(snapshot.labels.map((row) => [row.id, row])),
			project: new Map(snapshot.projects.map((row) => [row.id, row])),
			projectUpdate: new Map(snapshot.projectUpdates.map((row) => [row.id, row])),
			cycle: new Map(snapshot.cycles.map((row) => [row.id, row])),
			comment: new Map(snapshot.comments.map((row) => [row.id, row])),
			activity: new Map(snapshot.activities.map((row) => [row.id, row])),
			proposal: new Map(snapshot.proposals.map((row) => [row.id, row])),
			relation: new Map(snapshot.relations.map((row) => [row.id, row])),
			view: new Map(snapshot.views.map((row) => [row.id, row])),
			template: new Map(snapshot.templates.map((row) => [row.id, row])),
			member: new Map(snapshot.members.map((row) => [row.id, row])),
			subscription: new Map(snapshot.subscriptions.map((row) => [row.id, row])),
			inbox: new Map(snapshot.inbox.map((row) => [row.id, row])),
			pullRequest: new Map(snapshot.pullRequests.map((row) => [row.id, row])),
			source: new Map(snapshot.sources.map((row) => [row.id, row])),
			signal: new Map(snapshot.signals.map((row) => [row.id, row])),
			rule: new Map(snapshot.rules.map((row) => [row.id, row])),
			ruleLog: new Map(snapshot.ruleLogs.map((row) => [row.id, row])),
		};
		this.#version = snapshot.version;
		this.#hasData = true;
		this.#rebuild();
	}

	/**
	 * Applies a delta from the server. Versions already applied are skipped, so replaying is
	 * harmless. Returns false, without applying anything, if the delta starts after the current
	 * version: the versions in between were never seen.
	 */
	applyDelta({ from, to, ops }: Delta): boolean {
		if (to <= this.#version) return true;
		if (from > this.#version + 1) return false;

		const fresh = ops.filter((op) => op.version > this.#version);
		if (fresh.length > 0) {
			const draft = new Draft(this.#confirmed);
			for (const op of fresh) {
				if (op.op === "put") draft.put(op.entity, op.data as Entities[typeof op.entity]);
				else draft.delete(op.entity, op.id);
			}
			this.#confirmed = draft.finish();
		}
		this.#version = to;
		this.#rebuild();
		return true;
	}

	/** Queues mutations in order, skipping ids that are already queued. */
	addPending(...mutations: PendingMutation[]): void {
		const known = new Set(this.#pending.map((p) => p.id));
		const added = mutations.filter((p) => !known.has(p.id));
		if (added.length === 0) return;
		this.#pending = [...this.#pending, ...added];
		this.#rebuild();
	}

	removePending(id: string): PendingMutation | undefined {
		const removed = this.#pending.find((p) => p.id === id);
		if (!removed) return undefined;
		this.#pending = this.#pending.filter((p) => p !== removed);
		this.#rebuild();
		return removed;
	}

	/** The confirmed state, for writing to storage. */
	snapshot(): Snapshot {
		return {
			version: this.#version,
			teams: [...this.#confirmed.team.values()],
			statuses: [...this.#confirmed.status.values()],
			issues: [...this.#confirmed.issue.values()],
			labels: [...this.#confirmed.label.values()],
			projects: [...this.#confirmed.project.values()],
			projectUpdates: [...this.#confirmed.projectUpdate.values()],
			cycles: [...this.#confirmed.cycle.values()],
			comments: [...this.#confirmed.comment.values()],
			activities: [...this.#confirmed.activity.values()],
			proposals: [...this.#confirmed.proposal.values()],
			relations: [...this.#confirmed.relation.values()],
			views: [...this.#confirmed.view.values()],
			templates: [...this.#confirmed.template.values()],
			members: [...this.#confirmed.member.values()],
			subscriptions: [...this.#confirmed.subscription.values()],
			inbox: [...this.#confirmed.inbox.values()],
			pullRequests: [...this.#confirmed.pullRequest.values()],
			sources: [...this.#confirmed.source.values()],
			signals: [...this.#confirmed.signal.values()],
			rules: [...this.#confirmed.rule.values()],
			ruleLogs: [...this.#confirmed.ruleLog.values()],
		};
	}

	/** Marks the state out of date and tells the listeners, who read it when they need it. */
	#rebuild(): void {
		this.#stale = true;
		for (const listener of [...this.#listeners]) listener();
	}

	#build(): void {
		this.#stale = false;
		let tables = this.#confirmed;
		if (this.#pending.length > 0) {
			const draft = new Draft(tables);
			for (const pending of this.#pending) {
				if (pending.predict !== false) applyOptimistic(draft, pending, this.userId);
			}
			tables = draft.finish();
		}
		this.#state = toState(tables, this.#version, this.#activeIssues(tables.issue));
	}
}

function toState(
	tables: Tables,
	version: number,
	activeIssues: SyncState["activeIssues"],
): SyncState {
	return {
		version,
		teams: tables.team,
		statuses: tables.status,
		issues: tables.issue,
		activeIssues,
		labels: tables.label,
		projects: tables.project,
		projectUpdates: tables.projectUpdate,
		cycles: tables.cycle,
		comments: tables.comment,
		activities: tables.activity,
		proposals: tables.proposal,
		relations: tables.relation,
		views: tables.view,
		templates: tables.template,
		members: tables.member,
		subscriptions: tables.subscription,
		inbox: tables.inbox,
		pullRequests: tables.pullRequest,
		sources: tables.source,
		signals: tables.signal,
		rules: tables.rule,
		ruleLogs: tables.ruleLog,
	};
}
