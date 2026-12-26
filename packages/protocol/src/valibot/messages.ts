import * as v from "valibot";
import { ARCHIVE_PAGE_SIZE } from "../messages";
import { MAX_RULE_ACTIONS, MAX_RULE_CONDITIONS, RULE_TRIGGER_FIELDS } from "../rules";
import { plain } from "./issues";
import { maxChars, minChars } from "./length";
import { ruleAction, ruleCondition, ruleTrigger } from "./mutations";

/** Zod's `int` refuses a number beyond the safe integers; Valibot's `integer` does not. */
const int = v.pipe(
	v.number(),
	v.integer(),
	v.check((input: number) => Number.isSafeInteger(input)),
);
const id = v.pipe(v.string(), minChars(1), maxChars(64));

// Client -> server, as in `../messages-schema`.

export const helloMessage = plain(
	v.object({
		type: v.literal("hello"),
		protocol: int,
		clientId: id,
		since: v.pipe(int, v.minValue(0)),
	}),
);

export const mutateEnvelope = plain(
	v.object({ type: v.literal("mutate"), id, mutation: v.unknown() }),
);

export const clientMessage = plain(
	v.variant("type", [
		v.object({
			type: v.literal("hello"),
			protocol: int,
			clientId: id,
			since: v.pipe(int, v.minValue(0)),
		}),
		v.object({ type: v.literal("mutate"), id, mutation: v.unknown() }),
	]),
);

// Reads over HTTP, as in `../messages-schema`.

export const issueDetailsRequest = plain(v.object({ issueId: id }));

const archivedIssuesRequestEntries = { teamId: v.nullable(id) };

export const archivedIssuesRequest = plain(v.object(archivedIssuesRequestEntries));

export const archivedIssuesPageRequest = plain(
	v.object({
		...archivedIssuesRequestEntries,
		after: v.optional(v.nullable(id), null),
		limit: v.optional(v.pipe(int, v.minValue(1), v.maxValue(ARCHIVE_PAGE_SIZE)), ARCHIVE_PAGE_SIZE),
	}),
);

export const rulePreviewRequest = plain(
	v.object({
		issueId: id,
		trigger: ruleTrigger,
		conditions: v.pipe(v.array(ruleCondition), v.maxLength(MAX_RULE_CONDITIONS)),
		actions: v.pipe(v.array(ruleAction), v.minLength(1), v.maxLength(MAX_RULE_ACTIONS)),
		changedFields: v.pipe(
			v.array(v.picklist(RULE_TRIGGER_FIELDS)),
			v.maxLength(RULE_TRIGGER_FIELDS.length),
		),
		actorId: v.nullable(id),
	}),
);

/**
 * What a client checks an `ArchivedIssuesPage` against, as `archivedIssuesPage` in
 * `../messages`: the lists, the placing fields and a `next` that is there, an id or null.
 */
export const archivedIssuesPage = v.object({
	issues: v.array(
		v.looseObject({
			id: v.pipe(v.string(), v.minLength(1)),
			teamId: v.pipe(v.string(), v.minLength(1)),
			number: v.number(),
			archivedAt: v.nullable(v.number()),
		}),
	),
	comments: v.array(
		v.looseObject({
			id: v.pipe(v.string(), v.minLength(1)),
			issueId: v.pipe(v.string(), v.minLength(1)),
		}),
	),
	activities: v.array(
		v.looseObject({
			id: v.pipe(v.string(), v.minLength(1)),
			issueId: v.pipe(v.string(), v.minLength(1)),
		}),
	),
	next: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
});
