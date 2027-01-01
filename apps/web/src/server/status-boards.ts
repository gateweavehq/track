/**
 * POST /api/v1/status-boards/<key> (AGT-363): an outside program posts what it is doing as one
 * board. The bearer key admits it to one workspace; the key in the path is the program's own
 * name for the board, so a post never writes another program's board unless it means to.
 * Answers follow the events API: plain JSON errors, a retry-after where waiting helps.
 */
import { BOARD_BODY_BYTES, boardKey } from "@gateweave/track-protocol";
import { db } from "./auth";
import { countedByWhoSentIt } from "./auth/workers-address";
import { readText } from "./body";
import { demoEnabled } from "./demo/mode";
import { limitBadStatusKeys } from "./rate-limit";
import { findWorkspaceByStatusKey } from "./status-keys";
import { workspaceStub } from "./workspaces";

function missing(retryAfter?: number) {
	return Response.json(
		{ error: "not_found" },
		{
			status: 404,
			headers: retryAfter ? { "retry-after": String(retryAfter) } : undefined,
		},
	);
}

async function refuseStatusKey(request: Request) {
	const counted = await countedByWhoSentIt(new Request(request.url, { headers: request.headers }));
	const limit = await limitBadStatusKeys(counted.headers.get("cf-connecting-ip") ?? "unknown");
	return missing(limit.allowed ? undefined : (limit.retryAfter ?? undefined));
}

export const statusBoardPath = /^\/api\/v1\/status-boards\/([A-Za-z0-9_-]{1,64})\/?$/;

export async function handleStatusBoard(request: Request, key: string): Promise<Response> {
	if (demoEnabled()) return missing();
	if (request.method !== "POST") {
		return Response.json(
			{ error: "method_not_allowed" },
			{ status: 405, headers: { allow: "POST" } },
		);
	}
	if (!boardKey.test(key)) return missing();
	const bearer = /^Bearer (gwb_[A-Za-z0-9_-]{43})$/i.exec(
		request.headers.get("authorization") ?? "",
	)?.[1];
	const found = await findWorkspaceByStatusKey(db, bearer ?? null);
	if (!found) return refuseStatusKey(request);

	const raw = await readText(request, BOARD_BODY_BYTES, true);
	if (raw === null) {
		return Response.json({ error: "body_too_large" }, { status: 413 });
	}
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return Response.json({ error: "invalid_json" }, { status: 400 });
	}
	const result = await workspaceStub(found).putStatusBoard(key, body);
	switch (result.status) {
		case 503:
			return Response.json(
				{ error: "try_again" },
				{ status: 503, headers: { "retry-after": "60" } },
			);
		case 400:
			return Response.json({ error: "invalid_board" }, { status: 400 });
		case 409:
			return Response.json({ error: "board_limit" }, { status: 409 });
		case 200:
			return Response.json({ ok: true });
		default:
			return Response.json({ error: "try_again" }, { status: 503 });
	}
}
