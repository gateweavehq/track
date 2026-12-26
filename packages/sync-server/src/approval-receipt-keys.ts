import { minChars } from "@gateweave/track-protocol/valibot";
import { base64url, importJWK } from "jose";
import * as v from "valibot";

const algorithm = "Ed25519";

const publicKey = v.strictObject({
	kty: v.literal("OKP"),
	crv: v.literal(algorithm),
	alg: v.literal(algorithm),
	kid: v.pipe(
		v.string(),
		minChars(1),
		v.check((value) => value === value.trim()),
	),
	x: v.pipe(
		v.string(),
		v.regex(/^[A-Za-z0-9_-]{43}$/u),
		v.check((value) => base64url.encode(base64url.decode(value)) === value),
	),
	use: v.optional(v.literal("sig")),
});
const configuration = v.strictObject({
	issuer: v.string(),
	keys: v.array(publicKey),
});

/** A deployment can only publish keys explicitly listed in its own public receipt configuration. */
export function readApprovalReceiptJwks(raw: string | undefined) {
	if (!raw) return null;
	try {
		const parsed = v.safeParse(configuration, JSON.parse(raw));
		if (!parsed.success) return null;
		const { issuer, keys } = parsed.output;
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
