import { isAdminRole } from "@gateweave/track-protocol";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { and, asc, eq } from "drizzle-orm";
import * as v from "valibot";
import { rejectArrays, serverInput } from "../../lib/server-input";
import type { Database } from "../db";
import { schema } from "../db";
import { toRole } from "../roles";

/** Machine clients of Gateweave ID that a workspace lets read it over MCP. */
export function machineClients({ db }: { db: Database }) {
	const { machineClient, member } = schema;
	const workspaceId = v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64));
	const clientId = v.pipe(v.string(), v.trim(), v.minCodePoints(1), v.maxCodePoints(100));

	async function requireAdmin(organizationId: string, userId: string) {
		const row = await db
			.select({ role: member.role })
			.from(member)
			.where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
			.get();
		if (!row || !isAdminRole(toRole(row.role))) {
			throw new APIError("FORBIDDEN", {
				message: "Only workspace admins can manage machine clients",
			});
		}
	}

	return {
		id: "machine-clients",
		endpoints: {
			listMachineClients: createAuthEndpoint(
				"/machine-clients/list",
				{
					method: "GET",
					query: serverInput(rejectArrays(v.object({ organizationId: workspaceId }))),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const { organizationId } = ctx.query;
					await requireAdmin(organizationId, ctx.context.session.user.id);
					const rows = await db
						.select({
							clientId: machineClient.clientId,
							addedBy: machineClient.addedBy,
							createdAt: machineClient.createdAt,
						})
						.from(machineClient)
						.where(eq(machineClient.organizationId, organizationId))
						.orderBy(asc(machineClient.createdAt))
						.all();
					return ctx.json(rows);
				},
			),

			addMachineClient: createAuthEndpoint(
				"/machine-clients/add",
				{
					method: "POST",
					body: serverInput(rejectArrays(v.object({ organizationId: workspaceId, clientId }))),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const { organizationId, clientId: id } = ctx.body;
					const userId = ctx.context.session.user.id;
					await requireAdmin(organizationId, userId);
					await db
						.insert(machineClient)
						.values({
							organizationId,
							clientId: id,
							addedBy: userId,
							createdAt: Date.now(),
						})
						.onConflictDoNothing()
						.run();
					return ctx.json({ clientId: id });
				},
			),

			removeMachineClient: createAuthEndpoint(
				"/machine-clients/remove",
				{
					method: "POST",
					body: serverInput(rejectArrays(v.object({ organizationId: workspaceId, clientId }))),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const { organizationId, clientId: id } = ctx.body;
					await requireAdmin(organizationId, ctx.context.session.user.id);
					await db
						.delete(machineClient)
						.where(
							and(eq(machineClient.organizationId, organizationId), eq(machineClient.clientId, id)),
						)
						.run();
					return ctx.json({ clientId: id });
				},
			),
		},
	};
}
