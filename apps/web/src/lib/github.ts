import type { GitHubConnection } from "@gateweave/track-protocol";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import * as v from "valibot";
import { rejectArrays, serverInput } from "./server-input";

import type { WebhookOutcome } from "./webhooks";

export type { GitHubConnection } from "@gateweave/track-protocol";

export interface WorkspaceGitHub {
	admin: boolean;
	/** False where this server takes no deliveries, as on the public demo. */
	enabled: boolean;
	/** Where the workspace's connections receive deliveries; each adds its id. */
	endpoint: string;
	connections: GitHubConnection[];
	/**
	 * Where an admin installs the deployment's GitHub App for this workspace, a link that works
	 * for an hour; null where the server has no app.
	 */
	installUrl: string | null;
}

const slug = v.pipe(v.string(), v.minCodePoints(1));
const id = v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64));

const notMember: WebhookOutcome<never> = {
	ok: false,
	reason: "not_found",
	message: "You are no longer a member of this workspace",
};
const disabled: WebhookOutcome<never> = {
	ok: false,
	reason: "forbidden",
	message: "This server connects to no GitHub repositories",
};

// Connections live in the workspace's Durable Object, like webhooks, behind the same check.
async function access(workspace: string) {
	const { webhookAccess, webhooksEnabled } = await import("#/server/webhooks");
	return { access: await webhookAccess(workspace, getRequest()), enabled: webhooksEnabled() };
}

/** The workspace's GitHub connections, for admins. Null for non-members. */
export const getWorkspaceGitHub = createServerFn({ method: "GET" })
	.validator(serverInput(slug))
	.handler(async ({ data: workspace }): Promise<WorkspaceGitHub | null> => {
		const { access: found, enabled } = await access(workspace);
		if (!found) return null;
		const endpoint = `${found.link.origin}/api/github/${found.link.id}`;
		const none = { admin: false, enabled, endpoint, connections: [], installUrl: null };
		if (!found.admin) return none;
		const result = await found.stub.githubConnections(found.member);
		if (!result.ok) return none;
		const { githubAppInstallUrl } = await import("#/server/github-app");
		const installUrl = await githubAppInstallUrl(found.link.id, found.member.id);
		return { admin: true, enabled, endpoint, connections: result.value, installUrl };
	});

export const createGitHubConnection = createServerFn({ method: "POST" })
	.validator(serverInput(rejectArrays(v.object({ workspace: slug }))))
	.handler(
		async ({ data }): Promise<WebhookOutcome<{ connection: GitHubConnection; secret: string }>> => {
			const { access: found, enabled } = await access(data.workspace);
			if (!found) return notMember;
			if (!enabled) return disabled;
			return found.stub.createGitHubConnection(found.member);
		},
	);

export const rotateGitHubSecret = createServerFn({ method: "POST" })
	.validator(serverInput(rejectArrays(v.object({ workspace: slug, id }))))
	.handler(async ({ data }): Promise<WebhookOutcome<string>> => {
		const { access: found, enabled } = await access(data.workspace);
		if (!found) return notMember;
		if (!enabled) return disabled;
		return found.stub.rotateGitHubSecret(found.member, data.id);
	});

export const deleteGitHubConnection = createServerFn({ method: "POST" })
	.validator(serverInput(rejectArrays(v.object({ workspace: slug, id }))))
	.handler(async ({ data }): Promise<WebhookOutcome<null>> => {
		const { access: found } = await access(data.workspace);
		if (!found) return notMember;
		const result = await found.stub.deleteGitHubConnection(found.member, data.id);
		// An app installation's connection also lets go of the installation, which another
		// workspace may then connect without waiting for a delivery to show it is gone.
		if (result.ok) {
			const { forgetGitHubInstallation } = await import("#/server/github-app");
			await forgetGitHubInstallation(found.link.id, data.id);
		}
		return result;
	});
