import { createHash } from "node:crypto";
import type { Directory } from "@gateweave/track-sync-server";

/** The directory with each member's address replaced, for callers that are not given addresses. */
export function redactDirectory(directory: Directory): Directory {
	return {
		...directory,
		members: directory.members.map((member) => ({
			...member,
			email: `member-${createHash("sha256").update(member.id).digest("hex").slice(0, 12)}@redacted.invalid`,
		})),
	};
}
