import { readApprovalReceiptJwks } from "@gateweave/track-sync-server/approval-receipt-keys";

export const approvalReceiptJwksPath = "/api/approval-receipts/jwks";

export function handleApprovalReceiptJwks(request: Request, raw: string | undefined): Response {
	const config = readApprovalReceiptJwks(raw);
	const headers = { "cache-control": "no-store" };
	if (!config || new URL(request.url).origin !== config.issuer) {
		return new Response(null, { status: 404, headers });
	}
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response(null, { status: 405, headers: { ...headers, allow: "GET, HEAD" } });
	}
	return new Response(request.method === "HEAD" ? null : JSON.stringify(config.jwks), {
		headers: { ...headers, "content-type": "application/jwk-set+json" },
	});
}
