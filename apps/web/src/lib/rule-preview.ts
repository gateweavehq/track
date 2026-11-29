import { type RejectReason, type RulePreview, rulePreviewRequest } from "@gateweave/track-protocol";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

export type { RulePreview } from "@gateweave/track-protocol";

/** A preview's outcome, as the workspace's Durable Object decided it. */
export type RulePreviewOutcome =
	| { ok: true; value: RulePreview }
	| { ok: false; reason: RejectReason; message: string };

const slug = z.string().min(1);

/** Previews a draft rule on a current issue, for admins. It writes nothing. */
export const previewWorkspaceRule = createServerFn({ method: "POST" })
	.validator(z.object({ workspace: slug, input: rulePreviewRequest }))
	.handler(async ({ data }): Promise<RulePreviewOutcome> => {
		const { ruleAccess } = await import("#/server/rules");
		const found = await ruleAccess(data.workspace, getRequest());
		if (!found) {
			return {
				ok: false,
				reason: "not_found",
				message: "You are no longer a member of this workspace",
			};
		}
		return found.stub.rulePreview(found.member, data.input);
	});
