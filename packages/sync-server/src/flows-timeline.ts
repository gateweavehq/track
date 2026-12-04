import { SOURCE_ACTOR_ID } from "@gateweave/track-protocol";
import { and, desc, eq, or } from "drizzle-orm";
import type { z } from "zod";
import * as schema from "./db/schema";
import { FLOWS_BODY_LIMIT, type FlowsTarget, flowsEventSchema } from "./flows-contract";
import { ChangeSet } from "./log";
import { findIssueById } from "./queries";
import { admitSourceEvent, hasActiveFeedbackGrant, sourceWriteBudget } from "./source-events";
import type { Db } from "./state";

const PAGE_SIZE = 32;

export function findFlowsIssue(db: Db, issueId: string) {
	const issue = findIssueById(db, issueId);
	return issue && issue.archivedAt === null && !issue.intake && !issue.outboundExcluded
		? issue
		: null;
}

function parseEvent(raw: string) {
	try {
		return flowsEventSchema.safeParse(JSON.parse(raw)).data;
	} catch {
		return undefined;
	}
}

type Result = { status: 200 | 400 | 404 | 409 | 503 } | { status: 429; retryAfter: number };

export function writeFlowsEvent(
	db: Db,
	target: FlowsTarget,
	sourceId: string,
	keyId: string,
	raw: string | null,
	now: number,
) {
	const changes = new ChangeSet(db, SOURCE_ACTOR_ID, now);
	const answer = (response: Result) => ({ ...changes.result(), response });
	const limited = (reset: number) =>
		answer({ status: 429, retryAfter: Math.max(1, Math.ceil((reset - now) / 1000)) });
	const admission = admitSourceEvent(db, changes, sourceId, keyId);
	if (admission.status === 429) return limited(admission.reset);
	if (admission.status !== 200) return answer({ status: admission.status });

	const issue = findFlowsIssue(db, target.issueId);
	if (!issue || issue.teamId !== admission.source.teamId || hasActiveFeedbackGrant(db, sourceId))
		return answer({ status: 404 });
	const bytes = raw === null ? 0 : new TextEncoder().encode(raw).byteLength;
	const event = raw === null || bytes > FLOWS_BODY_LIMIT ? undefined : parseEvent(raw);
	if (!event) return answer({ status: 400 });
	if (sourceId !== target[event.kind === "release_link" ? "agentsSourceId" : "growthSourceId"])
		return answer({ status: 404 });
	if (event.releaseKey !== target.releaseKey) return answer({ status: 409 });

	const budget = sourceWriteBudget(admission.source, bytes, now);
	const result = recordEvent(db, target, event, budget.reset === null);
	if (result === "limited") return limited(budget.reset ?? now);
	if (result === "conflict") return answer({ status: 409 });
	if (result === "inserted") {
		const usage = [
			...budget.usage,
			{ at: now, bytes, filed: false, assigned: false, reopened: null },
		];
		db.update(schema.sources).set({ usage }).where(eq(schema.sources.id, sourceId)).run();
	}
	return answer({ status: 200 });
}

function recordEvent(
	db: Db,
	target: FlowsTarget,
	event: z.infer<typeof flowsEventSchema>,
	canInsert: boolean,
) {
	const links = schema.flowsReleaseLinks;
	const link = db
		.select()
		.from(links)
		.where(or(eq(links.issueId, target.issueId), eq(links.releaseKey, target.releaseKey)))
		.get();
	if (
		link &&
		(link.issueId !== target.issueId ||
			link.releaseKey !== target.releaseKey ||
			link.agentsSourceId !== target.agentsSourceId ||
			link.growthSourceId !== target.growthSourceId)
	)
		return "conflict";
	if (event.kind === "release_link") {
		const { agentsWorkspaceId, agentsRunId, flowRevision, signedSourceDigest } = event;
		if (link) {
			return link.agentsWorkspaceId === agentsWorkspaceId &&
				link.agentsRunId === agentsRunId &&
				link.flowRevision === flowRevision &&
				link.signedSourceDigest === signedSourceDigest
				? "replay"
				: "conflict";
		}
		if (!canInsert) return "limited";
		db.insert(links)
			.values({ ...target, agentsWorkspaceId, agentsRunId, flowRevision, signedSourceDigest })
			.run();
		return "inserted";
	}

	if (!link) return "conflict";
	const rows = schema.flowsTransitions;
	const { releaseKey, transitionId, sequence, state } = event;
	const providerRef = event.state === "sent" ? event.evidence.ref : null;
	const prior = db
		.select()
		.from(rows)
		.where(
			and(
				eq(rows.releaseKey, releaseKey),
				or(eq(rows.transitionId, transitionId), eq(rows.sequence, sequence)),
			),
		)
		.get();
	if (prior) {
		return prior.transitionId === transitionId &&
			prior.sequence === sequence &&
			prior.state === state &&
			prior.providerRef === providerRef
			? "replay"
			: "conflict";
	}
	if (!canInsert) return "limited";
	db.insert(rows).values({ releaseKey, transitionId, sequence, state, providerRef }).run();
	return "inserted";
}

export function readFlowsTimeline(db: Db, issueId: string, releaseKey: string) {
	const links = schema.flowsReleaseLinks;
	const linked = !!db
		.select({ issueId: links.issueId })
		.from(links)
		.where(and(eq(links.issueId, issueId), eq(links.releaseKey, releaseKey)))
		.get();
	const rows = schema.flowsTransitions;
	const transitions = linked
		? db
				.select({ sequence: rows.sequence, state: rows.state })
				.from(rows)
				.where(eq(rows.releaseKey, releaseKey))
				.orderBy(desc(rows.sequence))
				.limit(PAGE_SIZE + 1)
				.all()
		: [];
	return {
		linked,
		earlier: transitions.length > PAGE_SIZE,
		transitions: transitions.slice(0, PAGE_SIZE).reverse(),
	};
}

export type FlowsTimeline = ReturnType<typeof readFlowsTimeline>;
