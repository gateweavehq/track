import { loadApprovalReceiptVerification } from "@gateweave/track-sync-server/approval-receipt-keys";
import { exportJWK, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { approvalReceiptJwksPath, handleApprovalReceiptJwks } from "./approval-receipt-jwks";

const issuer = "https://track.example.test";
const request = (method = "GET", origin = issuer) =>
	new Request(origin + approvalReceiptJwksPath, { method });

async function publicKey(kid = "test-key") {
	const pair = await generateKeyPair("Ed25519", { extractable: true });
	const jwk = { ...(await exportJWK(pair.publicKey)), alg: "Ed25519", kid, use: "sig" };
	return { jwk, pair };
}

describe("approval receipt JWKS", () => {
	it("publishes only the configured public keys at the exact issuer origin", async () => {
		const { jwk } = await publicKey();
		const raw = JSON.stringify({ issuer, keys: [jwk] });
		const response = handleApprovalReceiptJwks(request(), raw);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("application/jwk-set+json");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ keys: [jwk] });
		expect(
			handleApprovalReceiptJwks(request("GET", "https://preview.example.test"), raw).status,
		).toBe(404);
		expect(handleApprovalReceiptJwks(request(), undefined).status).toBe(404);
		const head = handleApprovalReceiptJwks(request("HEAD"), raw);
		expect(head.status).toBe(200);
		expect(await head.text()).toBe("");
		const post = handleApprovalReceiptJwks(request("POST"), raw);
		expect(post.status).toBe(405);
		expect(post.headers.get("allow")).toBe("GET, HEAD");
	});

	it("fails closed for private material, duplicate IDs and invalid configuration", async () => {
		const { jwk, pair } = await publicKey();
		const privateJwk = { ...(await exportJWK(pair.privateKey)), alg: jwk.alg, kid: jwk.kid };
		const invalid = [
			JSON.stringify({ issuer, keys: [privateJwk] }),
			JSON.stringify({ issuer, keys: [jwk, jwk] }),
			JSON.stringify({ issuer: `${issuer}/`, keys: [jwk] }),
			JSON.stringify({ issuer, keys: [{ ...jwk, alg: "EdDSA" }] }),
			JSON.stringify({ issuer, keys: [{ ...jwk, x: `${"A".repeat(42)}B` }] }),
			"invalid JSON",
		];
		for (const raw of invalid) {
			const response = handleApprovalReceiptJwks(request(), raw);
			expect(response.status).toBe(404);
			expect(await response.text()).toBe("");
			expect(await loadApprovalReceiptVerification(raw)).toBeNull();
		}
	});

	it("imports a trusted verify key and drops it when the public configuration rotates", async () => {
		const current = await publicKey("current");
		const next = await publicKey("next");
		const config = await loadApprovalReceiptVerification(
			JSON.stringify({ issuer, keys: [current.jwk, next.jwk] }),
		);
		const key = config?.keys.get("current");
		if (!key) throw new Error("Missing test verification key");
		expect(config?.issuer).toBe(issuer);
		const token = await new SignJWT({})
			.setProtectedHeader({ alg: "Ed25519", kid: "current" })
			.setIssuer(issuer)
			.sign(current.pair.privateKey);
		await expect(jwtVerify(token, key, { issuer, algorithms: ["Ed25519"] })).resolves.toBeDefined();
		const rotated = await loadApprovalReceiptVerification(
			JSON.stringify({ issuer, keys: [next.jwk] }),
		);
		expect(Array.from(rotated?.keys.keys() ?? [])).toEqual(["next"]);
	});
});
