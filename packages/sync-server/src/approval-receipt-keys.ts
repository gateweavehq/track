import { base64url, importJWK } from "jose";
import { z } from "zod";

const algorithm = "Ed25519";

const publicKey = z.strictObject({
	kty: z.literal("OKP"),
	crv: z.literal(algorithm),
	alg: z.literal(algorithm),
	kid: z
		.string()
		.min(1)
		.refine((value) => value === value.trim()),
	x: z
		.string()
		.regex(/^[A-Za-z0-9_-]{43}$/u)
		.refine((value) => base64url.encode(base64url.decode(value)) === value),
	use: z.literal("sig").optional(),
});
const configuration = z.strictObject({
	issuer: z.string(),
	keys: z.array(publicKey),
});

/** A deployment can only publish keys explicitly listed in its own public receipt configuration. */
export function readApprovalReceiptJwks(raw: string | undefined) {
	if (!raw) return null;
	try {
		const parsed = configuration.safeParse(JSON.parse(raw));
		if (!parsed.success) return null;
		const { issuer, keys } = parsed.data;
		const url = new URL(issuer);
		if (url.protocol !== "https:" || url.origin !== issuer) return null;
		if (new Set(keys.map((key) => key.kid)).size !== keys.length) return null;
		return { issuer, jwks: { keys } };
	} catch {
		return null;
	}
}

/** Load verifier inputs from the current configuration, with no token-directed key lookup. */
export async function loadApprovalReceiptVerification(raw: string | undefined) {
	const config = readApprovalReceiptJwks(raw);
	if (!config) return null;
	try {
		const keys = new Map<string, CryptoKey>();
		for (const jwk of config.jwks.keys) {
			const key = await importJWK(jwk, algorithm);
			if (key instanceof Uint8Array || key.type !== "public") return null;
			keys.set(jwk.kid, key);
		}
		return { issuer: config.issuer, keys };
	} catch {
		return null;
	}
}
