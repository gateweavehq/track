import type * as v from "valibot";
import type { issueDisplay } from "./valibot/display";

export { issueDisplay } from "./valibot/display";
export type IssueDisplay = v.InferOutput<typeof issueDisplay>;
