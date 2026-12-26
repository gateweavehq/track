import * as v from "valibot";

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
