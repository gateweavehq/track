// How many test servers a run has, and which one belongs to the worker that asks.
import { resolve } from "node:path";
import { serverPort, stateFolder, workerCount, workerIndex } from "./own-servers.ts";

export const ROOT = resolve(import.meta.dirname, "..");

// Port 4711 keeps clear of `bun run dev` (4710). TRACK_E2E_PORT moves it, so two checkouts can run
// the tests at once. The next workers' servers are at 4811, 4911 and so on.
export const BASE_PORT = Number(process.env.TRACK_E2E_PORT) || 4711;

/** Where the stand-in for an OpenID Connect provider answers, for every server. */
export const PROVIDER_PORT = BASE_PORT + 40;

/** TRACK_E2E_WORKERS overrides what the machine is given. */
export const WORKERS = workerCount("TRACK_E2E_WORKERS");

/**
 * Where a server keeps its data. TRACK_E2E_STATE_DIR puts it elsewhere: CI's perf job keeps it in
 * memory (see ci.yml).
 */
export function stateOf(port: number): string {
	const elsewhere = process.env.TRACK_E2E_STATE_DIR;
	return elsewhere ? resolve(elsewhere, String(port)) : stateFolder(ROOT, port);
}

/** This worker's own server, and where it keeps its data. */
export const PORT = serverPort(BASE_PORT, workerIndex(WORKERS));
export const STATE = stateOf(PORT);
