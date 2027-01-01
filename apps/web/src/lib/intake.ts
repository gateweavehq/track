import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders, setResponseHeader } from "@tanstack/react-start/server";
import * as v from "valibot";
import { rejectArrays, serverInput } from "./server-input";

/**
 * What this server's ways in for requests can do: whether forms take requests (it has
 * Turnstile's keys), and the domain of intake email addresses, or null when they are off.
 */
export const getIntakeOptions = createServerFn({ method: "GET" }).handler(async () => {
	const { intakeFormsEnabled } = await import("#/server/intake-form");
	const { intakeEmailDomain } = await import("#/server/intake-email");
	return { forms: intakeFormsEnabled(), emailDomain: intakeEmailDomain() };
});

/** The public link to a team's request form. */
export function intakeFormUrl(workspaceId: string, formKey: string): string {
	return `${window.location.origin}/request/${encodeURIComponent(workspaceId)}/${formKey}`;
}

const requesterInput = rejectArrays(
	v.object({
		workspace: v.pipe(v.string(), v.minCodePoints(1)),
		issueId: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(100)),
	}),
);

/**
 * Who filed a request through a form or by email, for a member on its page: their address, and
 * a decision whose email did not go. Null for a request filed otherwise, or for a non-member.
 */
export const getRequester = createServerFn({ method: "GET" })
	.validator(serverInput(requesterInput))
	.handler(async ({ data }) => {
		const { getAuth, db } = await import("#/server/auth");
		const { findMembership, workspaceStub } = await import("#/server/workspaces");
		const session = await getAuth().api.getSession({ headers: getRequestHeaders() });
		const membership = session && (await findMembership(db, data.workspace, session.user.id));
		if (!membership) return null;
		// Who may see the address depends on who asks.
		setResponseHeader("Cache-Control", "no-store");
		const found = await workspaceStub(membership).requesterOf(data.issueId);
		if (!found) return null;
		const unsent = found.unsent && { accepted: found.unsent.accepted, at: found.unsent.at };
		return { email: found.email, unsent: unsent || null };
	});

/**
 * Sends once more the decision on a request whose email did not go, for a person who pressed
 * it. Agents do not press it. Null for a non-member.
 */
export const resendRequesterDecision = createServerFn({ method: "POST" })
	.validator(serverInput(requesterInput))
	.handler(async ({ data }) => {
		const { getAuth, db } = await import("#/server/auth");
		const { findMembership, workspaceStub } = await import("#/server/workspaces");
		const session = await getAuth().api.getSession({ headers: getRequestHeaders() });
		const membership = session && (await findMembership(db, data.workspace, session.user.id));
		if (!membership || membership.profile.role === "agent") return null;
		const result: "sent" | "skipped" | "failed" | "none" = await workspaceStub(
			membership,
		).resendRequesterNotice(data.issueId);
		return result;
	});
