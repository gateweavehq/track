import { WorkerEntrypoint } from "cloudflare:workers";
import type { BackupRow } from "@gateweave/track-sync-server";
import { asc, eq, gt } from "drizzle-orm";
import * as v from "valibot";
import { createDb, schema } from "./db";
import { findWorkspaceStub } from "./workspaces";

/** How many workspaces a page of `objects` holds. */
const PAGE = 100;

export const workspaceId = v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(200));

/**
 * Gateweave Backup's way in (docs/architecture.md, "Backups"). It lists the workspaces, then reads
 * each one's Durable Object with the SELECTs of a SQLite dump, which the object runs together and
 * rolls back. A named entrypoint has no route: only a Worker in the same account with a service
 * binding to it can call it, so that binding is the access, the way the gateways' checks are for
 * people and agents. Deleted workspaces aren't listed, and a name that isn't a workspace answers null
 * before any object is reached, so a backup never makes an empty one and can tell a workspace
 * deleted since it was listed from a failed read.
 */
export class Backup extends WorkerEntrypoint<Env> {
	/** The workspaces' ids, in order, a page at a time: pass back `cursor` for the next page. */
	async objects(cursor?: string): Promise<{ names: string[]; cursor?: string }> {
		const after = cursor === undefined ? undefined : v.parse(workspaceId, cursor);
		const rows = await createDb(this.env.DB)
			.select({ id: schema.organization.id })
			.from(schema.organization)
			.where(after === undefined ? undefined : gt(schema.organization.id, after))
			.orderBy(asc(schema.organization.id))
			.limit(PAGE + 1);
		const names = rows.slice(0, PAGE).map((row) => row.id);
		const last = names[names.length - 1];
		return rows.length > PAGE && last ? { names, cursor: last } : { names };
	}

	/** Runs a backup's reads in one workspace's Durable Object, or answers null if there is none. */
	async read(name: string, statements: string[]): Promise<BackupRow[][] | null> {
		const id = v.parse(workspaceId, name);
		const db = createDb(this.env.DB);
		const found = await db
			.select({ id: schema.organization.id })
			.from(schema.organization)
			.where(eq(schema.organization.id, id))
			.get();
		if (!found) return null;
		return (await findWorkspaceStub(db, id)).backupRead(statements);
	}
}
