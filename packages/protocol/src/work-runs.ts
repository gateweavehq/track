import type * as v from "valibot";
import type {
	claimWorkRunInput,
	reconcileWorkRunInput,
	registerWorkRunInput,
	reportWorkRunInput,
} from "./valibot/work-runs";

export {
	claimWorkRunInput,
	findWorkRunInput,
	reconcileWorkRunInput,
	registerWorkRunInput,
	reportWorkRunInput,
	workRunToken,
	workRunTokenHash,
} from "./valibot/work-runs";

export type RegisterWorkRunInput = v.InferOutput<typeof registerWorkRunInput>;
export type ClaimWorkRunInput = v.InferOutput<typeof claimWorkRunInput>;
export type ReconcileWorkRunInput = v.InferOutput<typeof reconcileWorkRunInput>;
export type ReportWorkRunInput = v.InferOutput<typeof reportWorkRunInput>;
