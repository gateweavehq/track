import * as v from "valibot";
import { plain } from "./issues";
import { maxChars, minChars } from "./length";
import { feedbackGrantSettings, sourceSettings, sourceUpdate } from "./sources";

const id = v.pipe(v.string(), minChars(1), maxChars(64));

/** What a source's settings page asks for, as `sourceAction` in `../source-settings`. */
export const sourceAction = plain(
	v.variant("kind", [
		v.strictObject({ kind: v.literal("create"), input: sourceSettings }),
		v.strictObject({ id, kind: v.literal("update"), input: sourceUpdate }),
		v.strictObject({ id, kind: v.literal("pause"), paused: v.boolean() }),
		v.strictObject({ id, kind: v.literal("assign"), assigneeId: v.nullable(id) }),
		v.strictObject({ id, kind: v.literal("grantFeedback"), input: feedbackGrantSettings }),
		v.strictObject({ id, kind: v.literal("revokeFeedback") }),
		v.strictObject({ id, kind: v.literal("delete") }),
		v.strictObject({ id, kind: v.literal("makeKey") }),
		v.strictObject({ id, kind: v.literal("revokeKey"), keyId: id }),
	]),
);
