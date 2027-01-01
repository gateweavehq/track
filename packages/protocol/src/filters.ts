// Plain values only: the schema lives in filters-schema.ts, so the browser loads no Zod for these.

/** Due-date filters: overdue, due within a week (both for open issues only), or no due date. */
export const DUE_FILTERS = ["overdue", "week", "none"] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];

/** Cycles named by where they stand: each issue's team's current cycle, or its next one. */
export const RELATIVE_CYCLES = ["current", "next"] as const;
export type RelativeCycle = (typeof RELATIVE_CYCLES)[number];
