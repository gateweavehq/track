import { z } from "zod";

const opaqueId = z
	.string()
	.min(1)
	.regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
// The producer's release keys include the repository and tag, separated by `/` and `@`.
export const flowsReleaseKey = z
	.string()
	.min(1)
	.max(200)
	.regex(/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/);
export const flowsSourceBinding = z.strictObject({
	releaseKey: flowsReleaseKey,
	agentsSourceId: opaqueId.max(64),
	growthSourceId: opaqueId.max(64),
});
export const flowsTarget = flowsSourceBinding.extend({ issueId: z.string().min(1).max(64) });
export type FlowsTarget = z.infer<typeof flowsTarget>;

const linkEvent = z.strictObject({
	kind: z.literal("release_link"),
	releaseKey: flowsReleaseKey,
	agentsWorkspaceId: opaqueId.max(128),
	agentsRunId: opaqueId.max(128),
	flowRevision: opaqueId.max(128),
	signedSourceDigest: z.string().regex(/^[0-9a-f]{64}$/),
});
const transition = z.strictObject({
	kind: z.literal("growth_transition"),
	releaseKey: flowsReleaseKey,
	transitionId: opaqueId.max(128),
	sequence: z.number().int().positive(),
});
export const flowsEventSchema = z.union([
	linkEvent,
	transition.extend({ state: z.enum(["waiting", "unknown", "rejected", "failed"]) }),
	transition.extend({
		state: z.literal("sent"),
		evidence: z.strictObject({ kind: z.literal("provider_confirmed"), ref: opaqueId.max(128) }),
	}),
]);
export const FLOWS_BODY_LIMIT = 2048;
