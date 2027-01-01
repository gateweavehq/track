// Frozen copy of src/display-schema.ts as it was before the move to Valibot (AGT-391), kept only so
// valibot-parity.test.ts can hold the Valibot schemas to what these answered. Do not import it
// from src.

import { z } from "zod";
import {
	GROUP_BYS,
	ISSUE_PROPERTIES,
	ORDER_BYS,
	SORT_COLUMNS,
	TABLE_COLUMNS,
} from "../../src/display";

/**
 * How a page of issues shows its issues, apart from which ones: grouping and order for the list
 * and the board, the properties on their rows and cards, and the table's columns and sort. A
 * property left out is the default (grouped by status, in manual order, every property and column
 * shown, the table unsorted), so `{}` and null mean the same.
 */
export const issueDisplay = z.object({
	groupBy: z.enum(GROUP_BYS).optional(),
	orderBy: z.enum(ORDER_BYS).optional(),
	properties: z.array(z.enum(ISSUE_PROPERTIES)).max(ISSUE_PROPERTIES.length).optional(),
	columns: z.array(z.enum(TABLE_COLUMNS)).max(TABLE_COLUMNS.length).optional(),
	sort: z.object({ column: z.enum(SORT_COLUMNS), direction: z.enum(["asc", "desc"]) }).optional(),
});
export type IssueDisplay = z.infer<typeof issueDisplay>;
