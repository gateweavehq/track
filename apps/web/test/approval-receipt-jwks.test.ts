import { exportJWK, generateKeyPair } from "jose";
import { expect, it } from "vitest";
import { approvalReceiptJwksPath } from "../src/server/approval-receipt-jwks";
import { startTrack } from "./track-worker";

const issuer = "https://track.test";
const url = new URL(approvalReceiptJwksPath, issuer);

it("uses the built Worker's approval receipt key configuration", async () => {
	const { publicKey } = await generateKeyPair("Ed25519", { extractable: true });
	const jwk = { ...(await exportJWK(publicKey)), alg: "Ed25519", kid: "receipt-test" };
	const track = await startTrack(issuer, {
		vars: { TRACK_APPROVAL_RECEIPT_KEYS: JSON.stringify({ issuer, keys: [jwk] }) },
	});
	try {
		const response = await track.fetch(url.href);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ keys: [jwk] });
		expect(track.outbound).toEqual([]);
	} finally {
		await track.dispose();
	}
});

it("keeps receipt key discovery off without configuration", async () => {
	const track = await startTrack(issuer);
	try {
		const response = await track.fetch(url.href);
		expect(response.status).toBe(404);
		expect(await response.text()).toBe("");
	} finally {
		await track.dispose();
	}
});
