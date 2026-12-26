import * as v from "valibot";
import { ISSUE_PRIORITIES } from "../domain";
import { DUE_FILTERS, RELATIVE_CYCLES } from "../filters";
import { STATUS_KEY_PATTERN } from "../statuses";
import { plain } from "./issues";
import { maxChars, minChars } from "./length";

const id = v.pipe(v.string(), minChars(1), maxChars(64));
const statusKey = v.pipe(v.string(), v.regex(STATUS_KEY_PATTERN));

/** A filter property: left out, or a list of one to `max` values. */
function values<TItem extends v.GenericSchema>(item: TItem, max: number) {
	return v.optional(v.pipe(v.array(item), v.minLength(1), v.maxLength(max)));
}

/** The entries of `issueFilters`, so a page's search schema can hold one property to Zod's answers. */
export const issueFilterEntries = {
	teamIds: values(id, 50),
	statuses: values(statusKey, 100),
	priorities: values(v.picklist(ISSUE_PRIORITIES), ISSUE_PRIORITIES.length),
	assigneeIds: values(v.nullable(id), 100),
	projectIds: values(v.nullable(id), 100),
	cycles: values(v.nullable(v.union([v.picklist(RELATIVE_CYCLES), id])), 100),
	labelIds: values(id, 50),
	due: v.optional(v.picklist(DUE_FILTERS)),
} as const;

/** Which issues a page or a saved view shows, as `issueFilters` in `../filters`. */
export const issueFilters = plain(v.object(issueFilterEntries));
