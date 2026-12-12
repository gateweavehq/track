import { jwtVerify, SignJWT } from "jose";
import {
	consumeApprovalReceipt,
	type IssueApprovalRow,
	readActiveApproval,
	reserveApprovalReceipt,
} from "./approvals";
import type { Db } from "./state";

interface ReceiptIssuer {
	issuer: string;
	audience: string;
	keyId: string;
	key: CryptoKey;
}

const receiptLifetimeMs = 120_000;
const tokenType = "gateweave-approval-v1+jwt";
const algorithm = "Ed25519";
const utf8 = new TextEncoder();
const invalidUnicode = /[\uD800-\uDFFF]/u;

async function sha256(value: string): Promise<string> {
	const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(value)));
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function trackApproverSubject(issuer: string, workspaceId: string, approvedBy: string) {
	return sha256(JSON.stringify(["track-approval-approver", issuer, workspaceId, approvedBy]));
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
		key.algorithm.name !== algorithm ||
		!key.usages.includes("sign")
	) {
		throw new Error("Invalid Track receipt issuer configuration");
	}
	const approval = readActiveApproval(db, target.issueId, target.lane, target.bindingId, clock());
	if (!approval || approval.id !== target.id || approval.receiptId !== null) return null;

	const [digest, subject] = await Promise.all([
		trackApprovalActionHash(workspaceId, approval),
		trackApproverSubject(issuer, workspaceId, approval.approvedBy),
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
		.setProtectedHeader({ alg: algorithm, typ: tokenType, kid: keyId })
		.setIssuer(issuer)
		.setSubject(subject)
		.setAudience(audience)
		.setJti(jti)
		.setIssuedAt(iat)
		.setExpirationTime(exp)
		.sign(key);
}

interface ReceiptVerifier {
	issuer: string;
	audience: string;
	keys: ReadonlyMap<string, CryptoKey>;
}

/** The authenticated caller supplies the workspace, exact dispatch target and executor policy. */
export async function redeemTrackApprovalReceipt(
	db: Db,
	workspaceId: string,
	expected: Pick<IssueApprovalRow, "id" | "issueId" | "issueVersion" | "lane" | "bindingId">,
	runId: string,
	token: string,
	verifier: ReceiptVerifier,
	clock = Date.now,
): Promise<IssueApprovalRow | null> {
	const target = { ...expected };
	const { issuer, audience } = verifier;
	if (!workspaceId || !runId || !issuer || !audience) return null;

	const digest = await trackApprovalActionHash(workspaceId, target);
	if (!digest) return null;

	let verified: Awaited<ReturnType<typeof jwtVerify>>;
	let verifiedKey: CryptoKey | undefined;
	try {
		verified = await jwtVerify(
			token,
			({ kid }) => {
				const key = kid ? verifier.keys.get(kid) : undefined;
				if (key?.type !== "public" || key.algorithm.name !== algorithm) {
					throw new Error("Untrusted Track receipt key");
				}
				verifiedKey = key;
				return key;
			},
			{
				issuer,
				audience,
				typ: tokenType,
				algorithms: [algorithm],
				maxTokenAge: receiptLifetimeMs / 1000,
				currentDate: new Date(clock()),
				requiredClaims: ["sub", "act", "method", "jti", "iat", "exp"],
			},
		);
	} catch {
		return null;
	}

	const { kid, typ } = verified.protectedHeader;
	if (!kid || typ !== tokenType) return null;
	const { aud, act, method, sub, jti, iat, exp } = verified.payload;
	if (
		aud !== audience ||
		act !== digest ||
		method !== "track" ||
		typeof sub !== "string" ||
		!sub ||
		typeof jti !== "string" ||
		!jti ||
		typeof iat !== "number" ||
		typeof exp !== "number" ||
		!Number.isSafeInteger(iat * 1000) ||
		!Number.isSafeInteger(exp * 1000) ||
		!Number.isSafeInteger(iat) ||
		!Number.isSafeInteger(exp) ||
		exp <= iat ||
		(exp - iat) * 1000 > receiptLifetimeMs
	)
		return null;

	const approval = readActiveApproval(db, target.issueId, target.lane, target.bindingId, clock());
	if (!approval || approval.id !== target.id) return null;
	if (sub !== (await trackApproverSubject(issuer, workspaceId, approval.approvedBy))) return null;
	const now = clock();
	if (!verifiedKey || verifier.keys.get(kid) !== verifiedKey) return null;

	return consumeApprovalReceipt(
		db,
		target,
		{
			receiptId: jti,
			receiptIssuer: issuer,
			receiptAudience: audience,
			receiptActionHash: digest,
			receiptIssuedAt: iat * 1000,
			receiptExpiresAt: exp * 1000,
		},
		runId,
		now,
	);
}
