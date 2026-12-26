// Frozen copy of src/source-settings.ts as it was before the move to Valibot (AGT-391), kept only so
// valibot-parity.test.ts can hold the Valibot schemas to what these answered. Do not import it
// from src.

import { z } from "zod";
import { feedbackGrantSettingsSchema, sourceSettingsSchema, sourceUpdateSchema } from "./sources";

const id = z.string().min(1).max(64);
const existing = z.object({ id });

export const sourceAction = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("create"), input: sourceSettingsSchema }),
	existing.extend({ kind: z.literal("update"), input: sourceUpdateSchema }).strict(),
	existing.extend({ kind: z.literal("pause"), paused: z.boolean() }).strict(),
	existing.extend({ kind: z.literal("assign"), assigneeId: id.nullable() }).strict(),
	existing
		.extend({ kind: z.literal("grantFeedback"), input: feedbackGrantSettingsSchema })
		.strict(),
	existing.extend({ kind: z.literal("revokeFeedback") }).strict(),
	existing.extend({ kind: z.literal("delete") }).strict(),
	existing.extend({ kind: z.literal("makeKey") }).strict(),
	existing.extend({ kind: z.literal("revokeKey"), keyId: id }).strict(),
]);
export type SourceAction = z.input<typeof sourceAction>;
