import { isAdminRole } from "@gateweave/track-protocol";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import * as v from "valibot";
import type { AgentInfo } from "#/server/auth/agents";
import { rejectArrays, serverInput } from "./server-input";

export type { AgentInfo, AgentKeyInfo } from "#/server/auth/agents";

/**
 * The workspace's agents and their keys, for admins, with the MCP endpoint they connect to (null
 * where the server has no pinned base URL, so no MCP). Null if the caller is not a member.
 */
export const getWorkspaceAgents = createServerFn({ method: "GET" })
	.validator(serverInput(v.pipe(v.string(), v.minCodePoints(1))))
	.handler(async ({ data: slug }) => {
		const { getAuth, db, idIssuer, mcpResource } = await import("#/server/auth");
		const auth = getAuth();
		const { findMembership } = await import("#/server/workspaces");
		const headers = getRequestHeaders();
		const session = await auth.api.getSession({ headers });
		const membership = session && (await findMembership(db, slug, session.user.id));
		if (!membership) return null;

		const admin = isAdminRole(membership.profile.role);
		const agents: AgentInfo[] = admin
			? await auth.api.listAgents({ query: { organizationId: membership.workspaceId }, headers })
			: [];
		const machineClients: MachineClientInfo[] = admin
			? await auth.api.listMachineClients({
					query: { organizationId: membership.workspaceId },
					headers,
				})
			: [];
		return {
			admin,
			agents,
			machineClients,
			machineReaders: Boolean(idIssuer && mcpResource),
			mcpUrl: mcpResource ?? null,
		};
	});

export interface MachineClientInfo {
	clientId: string;
	addedBy: string;
	createdAt: number;
}

const machineClientInput = rejectArrays(
	v.object({
		organizationId: v.pipe(v.string(), v.minCodePoints(1)),
		clientId: v.pipe(v.string(), v.trim(), v.minCodePoints(1), v.maxCodePoints(100)),
	}),
);

/** Adds an ID machine client id to a workspace, for one of its admins. */
export const addWorkspaceMachineClient = createServerFn({ method: "POST" })
	.validator(serverInput(machineClientInput))
	.handler(async ({ data }) => {
		const { getAuth } = await import("#/server/auth");
		const result = await getAuth().api.addMachineClient({
			body: data,
			headers: getRequestHeaders(),
		});
		return result;
	});

/** Removes an ID machine client id from a workspace, ending its read access. */
export const removeWorkspaceMachineClient = createServerFn({ method: "POST" })
	.validator(serverInput(machineClientInput))
	.handler(async ({ data }) => {
		const { getAuth } = await import("#/server/auth");
		const result = await getAuth().api.removeMachineClient({
			body: data,
			headers: getRequestHeaders(),
		});
		return result;
	});
