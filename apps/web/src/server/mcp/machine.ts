import { eq } from "drizzle-orm";
import {
	createRemoteJWKSet,
	decodeJwt,
	errors,
	type JWTPayload,
	type JWTVerifyGetKey,
	jwtVerify,
} from "jose";
import * as v from "valibot";
import { rejectArrays } from "#/lib/server-input";
import type { Database } from "../db";
import { schema } from "../db";

export const MACHINE_READ_SCOPE = "track:read";

export class MissingReadScope extends Error {
	constructor() {
		super(`The token needs the ${MACHINE_READ_SCOPE} scope`);
	}
}

/** ID's public keys could not be had, so a token can be neither accepted nor refused. */
export class MachineKeysUnavailable extends Error {
	constructor(cause: unknown) {
		super("The keys that check machine tokens could not be reached", { cause });
	}
}

const remoteKeys = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function keysFor(issuer: string) {
	let keys = remoteKeys.get(issuer);
	if (!keys) {
		keys = createRemoteJWKSet(new URL("/api/auth/jwks", issuer));
		remoteKeys.set(issuer, keys);
	}
	return keys;
}

/**
 * The issuer's key for a token. Only a token that names no key the issuer has is the token's own
 * fault: any other failure is the keys', which jose gives up on after 5 seconds.
 */
function keyFor(issuer: string): JWTVerifyGetKey {
	return async (header, token) => {
		try {
			return await keysFor(issuer)(header, token);
		} catch (error) {
			if (
				error instanceof errors.JWKSNoMatchingKey ||
				error instanceof errors.JWKSMultipleMatchingKeys ||
				error instanceof errors.JOSENotSupported
			)
				throw error;
			throw new MachineKeysUnavailable(error);
		}
	};
}

/** Whether this bearer token says ID made it, before its signature is checked. */
export function saysMachineIssuer(token: string, issuer: string): boolean {
	try {
		return decodeJwt(token).iss === issuer;
	} catch {
		return false;
	}
}

/**
 * Verifies an ID machine token against ID's public keys, issuer and this endpoint's audience.
 * Null means it is not such a token. A verified token without `track:read` is a 403, not a bad token.
 * Throws `MachineKeysUnavailable` when the keys cannot be had.
 */
export async function verifyMachineToken(
	token: string,
	issuer: string,
	audience: string,
): Promise<{ clientId: string; expiresAt: number } | null> {
	let payload: JWTPayload;
	try {
		({ payload } = await jwtVerify(token, keyFor(issuer), {
			issuer,
			audience,
			typ: "at+jwt",
			requiredClaims: ["exp", "sub", "client_id"],
		}));
	} catch (error) {
		if (error instanceof MachineKeysUnavailable) throw error;
		return null;
	}
	// ID sets the subject to the client id for this grant and issues a single-audience token.
	if (
		typeof payload.client_id !== "string" ||
		payload.sub !== payload.client_id ||
		typeof payload.exp !== "number" ||
		(Array.isArray(payload.aud) && payload.aud.length !== 1)
	)
		return null;

	const scopes = typeof payload.scope === "string" ? payload.scope.split(" ") : [];
	if (!scopes.includes(MACHINE_READ_SCOPE)) throw new MissingReadScope();
	return { clientId: payload.client_id, expiresAt: payload.exp };
}

/** The workspaces whose admins have allowed one ID client id. */
export async function machineWorkspaces(db: Database, clientId: string) {
	const { machineClient, organization, workspaceLocation } = schema;
	return db
		.select({
			workspaceId: machineClient.organizationId,
			slug: organization.slug,
			name: organization.name,
			jurisdiction: workspaceLocation.jurisdiction,
		})
		.from(machineClient)
		.innerJoin(organization, eq(machineClient.organizationId, organization.id))
		.leftJoin(workspaceLocation, eq(workspaceLocation.workspaceId, organization.id))
		.where(eq(machineClient.clientId, clientId))
		.all();
}

export const machineRowsSchema = v.array(
	rejectArrays(
		v.object({
			workspaceId: v.string(),
			slug: v.string(),
			name: v.string(),
			jurisdiction: v.nullable(v.string()),
		}),
	),
);
export type MachineWorkspace = v.InferOutput<typeof machineRowsSchema>[number];
