/**
 * Member reads and admin writes for status boards (AGT-363). The overview asks for the boards
 * of its workspace here; settings mints and removes the keys the programs post with.
 */
import type { StatusBoard } from "@gateweave/track-protocol";
import { plain } from "@gateweave/track-protocol/valibot";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import * as v from "valibot";
import { serverInput } from "./server-input";
import { waitingInput } from "./waiting";

/** The boards of the workspace, for the overview. Null for non-members. */
export const getStatusBoards = createServerFn({ method: "GET" })
	.validator(serverInput(waitingInput))
	.handler(async ({ data }): Promise<StatusBoard[] | null> => {
		const { webhookAccess } = await import("#/server/webhooks");
		const found = await webhookAccess(data.workspace, getRequest());
		if (!found) return null;
		return found.stub.readStatusBoards(found.member);
	});

const boardKeyInput = plain(
	v.object({
		workspace: v.pipe(v.string(), v.minCodePoints(1)),
		key: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)),
	}),
);

/** Removes a board. Only a member with the workspace's admin rights; answers whether it went. */
export const removeStatusBoard = createServerFn({ method: "POST" })
	.validator(serverInput(boardKeyInput))
	.handler(async ({ data }): Promise<boolean> => {
		const { webhookAccess } = await import("#/server/webhooks");
		const found = await webhookAccess(data.workspace, getRequest());
		if (!found?.admin) return false;
		return found.stub.removeStatusBoard(found.member, data.key);
	});

export interface StatusKeyRow {
	id: string;
	start: string;
	createdAt: number;
}

/** The workspace's status keys, prefixes only. Null for non-admins. */
export const getStatusKeys = createServerFn({ method: "GET" })
	.validator(serverInput(waitingInput))
	.handler(async ({ data }): Promise<StatusKeyRow[] | null> => {
		const { webhookAccess } = await import("#/server/webhooks");
		const { db } = await import("#/server/auth");
		const { statusKeys } = await import("#/server/status-keys");
		const found = await webhookAccess(data.workspace, getRequest());
		if (!found?.admin) return null;
		return statusKeys(db, found.link.id);
	});

/** Mints a status key. The secret is answered once and never survives. Null when full or refused. */
export const mintStatusKey = createServerFn({ method: "POST" })
	.validator(serverInput(waitingInput))
	.handler(async ({ data }): Promise<{ id: string; secret: string } | null> => {
		const { webhookAccess } = await import("#/server/webhooks");
		const { db } = await import("#/server/auth");
		const { makeStatusKey } = await import("#/server/status-keys");
		const found = await webhookAccess(data.workspace, getRequest());
		if (!found?.admin) return null;
		return makeStatusKey(db, found.link.id);
	});

const keyIdInput = plain(
	v.object({
		workspace: v.pipe(v.string(), v.minCodePoints(1)),
		id: v.pipe(v.string(), v.minCodePoints(1)),
	}),
);

/** Removes a status key; posts with it stop at once. Answers whether it was there. */
export const removeStatusKey = createServerFn({ method: "POST" })
	.validator(serverInput(keyIdInput))
	.handler(async ({ data }): Promise<boolean> => {
		const { webhookAccess } = await import("#/server/webhooks");
		const { db } = await import("#/server/auth");
		const keys = await import("#/server/status-keys");
		const found = await webhookAccess(data.workspace, getRequest());
		if (!found?.admin) return false;
		return keys.removeStatusKey(db, found.link.id, data.id);
	});

/** Restores exported boards on an import. Admins only; answers how many went in and how many dropped. */
// The boards travel as text: each is checked whole in the workspace object, and a JSON string
// keeps the transport's own shape-checking out of their way.
const restoreInput = plain(
	v.object({
		workspace: v.pipe(v.string(), v.minCodePoints(1)),
		boardsJson: v.pipe(v.string(), v.maxLength(8 * 64 * 1024)),
	}),
);

export const restoreStatusBoards = createServerFn({ method: "POST" })
	.validator(serverInput(restoreInput))
	.handler(async ({ data }): Promise<{ restored: number; dropped: number } | null> => {
		const { webhookAccess } = await import("#/server/webhooks");
		const found = await webhookAccess(data.workspace, getRequest());
		if (!found?.admin) return null;
		let boards: unknown[];
		try {
			const parsed: unknown = JSON.parse(data.boardsJson);
			if (!Array.isArray(parsed)) return null;
			boards = parsed.slice(0, 8);
		} catch {
			return null;
		}
		return found.stub.restoreStatusBoards(found.member, boards);
	});
