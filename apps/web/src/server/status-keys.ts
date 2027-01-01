/**
 * Bearer keys for status-board posts (AGT-363), the same shape as source keys: the secret is
 * shown once, only its hash and a short prefix survive. One key posts every board of its
 * workspace; the program names its board in the path.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./db";
import { schema } from "./db";

const { statusKey, organization, workspaceLocation } = schema;
const keyPattern = /^gwb_[A-Za-z0-9_-]{43}$/;

/** A workspace holds at most this many live status keys. */
export const STATUS_KEYS_PER_WORKSPACE = 8;

async function digest(key: string) {
	const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
	return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Even an absent credential takes the same indexed D1 read. No key has the empty hash. */
export async function findWorkspaceByStatusKey(db: Database, key: string | null) {
	const hash = key !== null && keyPattern.test(key) ? await digest(key) : "";
	return (
		(await db
			.select({
				keyId: statusKey.id,
				workspaceId: organization.id,
				slug: organization.slug,
				jurisdiction: workspaceLocation.jurisdiction,
			})
			.from(statusKey)
			.innerJoin(organization, eq(organization.id, statusKey.organizationId))
			.leftJoin(workspaceLocation, eq(workspaceLocation.workspaceId, organization.id))
			.where(eq(statusKey.hash, hash))
			.get()) ?? null
	);
}

export function statusKeys(db: Database, workspaceId: string) {
	return db
		.select({ id: statusKey.id, start: statusKey.start, createdAt: statusKey.createdAt })
		.from(statusKey)
		.where(eq(statusKey.organizationId, workspaceId))
		.all();
}

export function newStatusKey(id: string = crypto.randomUUID()) {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	const secret =
		"gwb_" +
		btoa(String.fromCharCode(...bytes))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
	return { id, secret };
}

/** The count check and the insert are one statement, so two mints at once stay inside the limit. */
export async function makeStatusKey(
	db: Database,
	workspaceId: string,
	{ id, secret } = newStatusKey(),
) {
	const hash = await digest(secret);
	const result =
		await db.run(sql`insert into ${statusKey} (id, organization_id, hash, start, created_at)
		select ${id}, ${workspaceId}, ${hash}, ${secret.slice(0, 12)}, ${Date.now()}
		where (select count(*) from ${statusKey} where ${statusKey.organizationId} = ${workspaceId}) < ${STATUS_KEYS_PER_WORKSPACE}`);
	return result.meta.changes === 1 ? { id, secret } : null;
}

export async function removeStatusKey(db: Database, workspaceId: string, id: string) {
	const result = await db
		.delete(statusKey)
		.where(and(eq(statusKey.organizationId, workspaceId), eq(statusKey.id, id)))
		.run();
	return result.meta.changes === 1;
}
