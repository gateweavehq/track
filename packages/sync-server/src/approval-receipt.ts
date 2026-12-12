import { SignJWT } from "jose";
import { type IssueApprovalRow, readActiveApproval, reserveApprovalReceipt } from "./approvals";
import type { Db } from "./state";

interface ReceiptIssuer {
	issuer: string;
	audience: string;
	keyId: string;
	key: CryptoKey;
}

const receiptLifetimeMs = 120_000;
const utf8 = new TextEncoder();
const invalidUnicode = /[\uD800-\uDFFF]/u;

async function sha256(value: string): Promise<string> {
	const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(value)));
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The receipt issuer and executor use the same fixed Track action shape. */
export async function trackApprovalActionHash(
	workspaceId: string,
	approval: Pick<IssueApprovalRow, "bindingId" | "issueId" | "issueVersion" | "lane">,
): Promise<string | null> {
	// This fixed scalar shape is already ordered by JCS member order.
	const args = {
		bindingId: approval.bindingId,
		issueId: approval.issueId,
		issueVersion: approval.issueVersion,
		lane: approval.lane,
		workspaceId,
	};
	if (
		!Number.isSafeInteger(args.issueVersion) ||
		Object.values(args).some((value) => typeof value === "string" && invalidUnicode.test(value))
	)
		return null;
	return sha256(JSON.stringify({ args, tool: "track.dispatch" }));
}

/** workspaceId and signing configuration are selected by the authenticated server caller. */
export async function issueTrackApprovalReceipt(
	db: Db,
	workspaceId: string,
	target: Pick<IssueApprovalRow, "id" | "issueId" | "lane" | "bindingId">,
	signer: ReceiptIssuer,
	clock = Date.now,
): Promise<string | null> {
	const { issuer, audience, keyId, key } = signer;
	if (
		!workspaceId ||
		!audience ||
		!keyId ||
		new URL(issuer).protocol !== "https:" ||
		key.type !== "private" ||
		key.algorithm.name !== "Ed25519" ||
		!key.usages.includes("sign")
	) {
		throw new Error("Invalid Track receipt issuer configuration");
	}
	const approval = readActiveApproval(db, target.issueId, target.lane, target.bindingId, clock());
	if (!approval || approval.id !== target.id || approval.receiptId !== null) return null;

	const [digest, subject] = await Promise.all([
		trackApprovalActionHash(workspaceId, approval),
		sha256(JSON.stringify(["track-approval-approver", issuer, workspaceId, approval.approvedBy])),
	]);
	if (digest === null) return null;

	const now = clock();
	const iat = Math.floor(now / 1000);
	const exp = Math.floor(Math.min(now + receiptLifetimeMs, approval.expiresAt) / 1000);
	if (exp <= iat) return null;
	const jti = crypto.randomUUID();
	const reserved = reserveApprovalReceipt(
		db,
		approval,
		{
			receiptId: jti,
			receiptIssuer: issuer,
			receiptAudience: audience,
			receiptActionHash: digest,
			receiptIssuedAt: iat * 1000,
			receiptExpiresAt: exp * 1000,
		},
		now,
	);
	if (!reserved) return null;

	return new SignJWT({ act: digest, method: "track" })
		.setProtectedHeader({ alg: "Ed25519", typ: "gateweave-approval-v1+jwt", kid: keyId })
		.setIssuer(issuer)
		.setSubject(subject)
		.setAudience(audience)
		.setJti(jti)
		.setIssuedAt(iat)
		.setExpirationTime(exp)
		.sign(key);
}
