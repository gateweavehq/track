import * as v from "valibot";
import { GROUP_BYS, ISSUE_PROPERTIES, ORDER_BYS, SORT_COLUMNS, TABLE_COLUMNS } from "../display";
import { plain } from "./issues";

/** The entries of `issueDisplay`, so a page's search schema can hold one property to Zod's answers. */
export const issueDisplayEntries = {
	groupBy: v.optional(v.picklist(GROUP_BYS)),
	orderBy: v.optional(v.picklist(ORDER_BYS)),
	properties: v.optional(
		v.pipe(v.array(v.picklist(ISSUE_PROPERTIES)), v.maxLength(ISSUE_PROPERTIES.length)),
	),
	columns: v.optional(
		v.pipe(v.array(v.picklist(TABLE_COLUMNS)), v.maxLength(TABLE_COLUMNS.length)),
	),
	sort: v.optional(
		plain(v.object({ column: v.picklist(SORT_COLUMNS), direction: v.picklist(["asc", "desc"]) })),
	),
} as const;

/** How a page of issues shows its issues, as `issueDisplay` in `../display`. */
export const issueDisplay = plain(v.object(issueDisplayEntries));
