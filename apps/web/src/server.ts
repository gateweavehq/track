import { env } from "cloudflare:workers";
import handler from "@tanstack/react-start/server-entry";
import { isAutomated } from "./lib/intake-email";
import { approvalReceiptJwksPath, handleApprovalReceiptJwks } from "./server/approval-receipt-jwks";
import { db, handleAuthRequest } from "./server/auth";
import { handleChanges } from "./server/changes";
import { handleConnectRequest, isConnectRequest, sweepAllConnections } from "./server/connect";
import { pruneExpired } from "./server/db/prune";
import { demoEnabled } from "./server/demo/mode";
import { retryErasures } from "./server/erasure";
import { handleEvent } from "./server/events";
import { handleFileRequest, isFileRequest } from "./server/files";
import { finishAnswer } from "./server/finish-answer";
import { handleFlowsRequest, isFlowsRequest } from "./server/flows-pilot";
import { handleGitHubRequest, isGitHubRequest } from "./server/github";
import { handleGitHubAppRequest, isGitHubAppRequest } from "./server/github-app";
import { handleIntakeEmail } from "./server/intake-email";
import {
	handleIntakeFormRequest,
	isIntakeFormRequest,
	refuseProductionTurnstileTestKeys,
} from "./server/intake-form";
import { handleIntakeKeysRequest, isIntakeKeysRequest } from "./server/intake-keys";
import { handleJobsHealth, runDailyStep } from "./server/jobs";
import { handleMcpRequest, isMcpRequest, mcpProtectedMetadata } from "./server/mcp";
import {
	externalMcpMetadata,
	handleExternalMcpRequest,
	isExternalMcpRequest,
} from "./server/mcp/external";
import { retryMemberships } from "./server/membership-sync";
import { moveWorkspaces } from "./server/move";
import { newNonce, withSecurityHeaders } from "./server/security-headers";
import { handleStatusBoard, statusBoardPath } from "./server/status-boards";
import { handleSyncRequest, isSyncRequest } from "./server/sync";
import { handleUnsubscribeRequest, isUnsubscribeRequest } from "./server/unsubscribe";
import { handleWorkRunRequest, isWorkRunRequest } from "./server/work-runs";
import { retryWorkspaceDeletions } from "./server/workspace-deletion";
import { retryRelinks } from "./server/workspace-relink";

export { Backup } from "./server/backup";
export { RateLimiter } from "./server/rate-limit";
export { WorkspaceDO } from "./server/workspace-do";

/** OAuth discovery documents for MCP clients. Better Auth serves them at the root. */
const OAUTH_DISCOVERY =
	/^\/\.well-known\/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(\/|$)/;

/**
 * A branch's Preview gets none of the Worker's bindings or secrets, and accounts can't be run safely
 * without the database and the secret. So such a deployment serves nothing else.
 */
function isSetUp() {
	return Boolean(env.DB && env.BETTER_AUTH_SECRET);
}

function notSetUp() {
	return new Response(
		"This deployment has no database or no BETTER_AUTH_SECRET, so it serves nothing. A Preview of a branch gets neither by itself: see Preview builds in docs/self-hosting.md.\n",
		{ status: 503, headers: { "content-type": "text/plain; charset=utf-8" } },
	);
}

async function route(request: Request, nonce: string): Promise<Response> {
	const url = new URL(request.url);
	if (url.pathname === "/robots.txt" && (request.method === "GET" || request.method === "HEAD")) {
		return new Response(request.method === "HEAD" ? null : "User-agent: *\nAllow: /\n", {
			headers: { "Content-Type": "text/plain; charset=utf-8" },
		});
	}
	// Before the set-up check: a status page asks even a deployment without a database, and gets 503.
	if (url.pathname === "/health/jobs" && request.method === "GET") {
		return env.DB
			? handleJobsHealth(db, demoEnabled(), {
					email: Boolean(env.EMAIL && env.EMAIL_FROM),
					push: Boolean(env.PUSH_VAPID_KEY) && !demoEnabled(),
				})
			: Response.json(
					{ ok: false, jobs: [] },
					{ status: 503, headers: { "cache-control": "public, max-age=60" } },
				);
	}
	if (!isSetUp()) return notSetUp();
	if (url.pathname === approvalReceiptJwksPath) {
		return handleApprovalReceiptJwks(request, env.TRACK_APPROVAL_RECEIPT_KEYS);
	}
	const statusBoardMatch = statusBoardPath.exec(url.pathname);
	if (statusBoardMatch?.[1]) return handleStatusBoard(request, statusBoardMatch[1]);
	if (url.pathname === "/api/events") return handleEvent(request);
	if (url.pathname === "/changes") return handleChanges(request);
	if (isWorkRunRequest(url)) return handleWorkRunRequest(request);
	if (isFlowsRequest(url)) return handleFlowsRequest(request);
	if (isIntakeKeysRequest(url)) return handleIntakeKeysRequest(request);
	// Sync is handled before TanStack Start so WebSocket upgrade responses pass through untouched.
	if (isSyncRequest(url)) return handleSyncRequest(request);
	if (isMcpRequest(url)) return handleMcpRequest(request);
	if (isExternalMcpRequest(url)) return handleExternalMcpRequest(request);
	const operatorMetadata = mcpProtectedMetadata(request);
	if (operatorMetadata) return operatorMetadata;
	const externalMetadata = externalMcpMetadata(request);
	if (externalMetadata) return externalMetadata;
	// Uploads stream to R2 as they arrive, without TanStack Start reading the body first.
	// Finished even when the visitor leaves, so a cut-off upload still gives its reservation back.
	if (isFileRequest(url)) return finishAnswer(handleFileRequest(request));
	// GitHub signs the raw body, so it reaches the workspace unread.
	if (isGitHubAppRequest(url)) return handleGitHubAppRequest(request);
	if (isGitHubRequest(url)) return handleGitHubRequest(request);
	// Mail clients post here for one-click unsubscribe, with no session.
	if (isUnsubscribeRequest(url)) return handleUnsubscribeRequest(request);
	// A team's public request form: a page of its own, for people who are not signed in.
	if (isIntakeFormRequest(url)) return handleIntakeFormRequest(request);
	// Another server finishing, or taking back, a connection it asked an admin to approve.
	if (isConnectRequest(url)) return handleConnectRequest(request);
	if (OAUTH_DISCOVERY.test(url.pathname)) return handleAuthRequest(request);
	return finishAnswer(handler.fetch(request, { context: { nonce } }));
}

export default {
	async fetch(request) {
		refuseProductionTurnstileTestKeys(env);
		const nonce = newNonce();
		const response = await route(request, nonce);
		// Vite's dev server adds inline scripts of its own for hot reload, which have no nonce.
		if (import.meta.env.DEV) return response;
		return withSecurityHeaders(request, response, {
			nonce,
			oidcIssuer: env.OIDC_ISSUER,
			staging: env.GATEWEAVE_ENVIRONMENT === "staging",
		});
	},
	// Email Routing sends mail for teams' intake addresses here (INTAKE_EMAIL_DOMAIN).
	async email(message) {
		if (!isSetUp()) {
			// Nobody could sign in to read what this filed, so the sender hears it went nowhere. A bounce
			// or an out-of-office reply would only come back, so it is dropped, as an address that works
			// drops it.
			if (!isAutomated(message.headers)) {
				message.setReject("This deployment is not set up to take email");
			}
			return;
		}
		await handleIntakeEmail(message);
	},
	// Every deployment clears what is past its time once a day. The demo's Cron Trigger runs every 10
	// minutes instead, and deletes its visitors first, the promise it has to keep.
	// Each step has its own catch, so one that throws leaves the others to run, and keeps its last run
	// for GET /health/jobs.
	async scheduled() {
		if (demoEnabled()) {
			await runDailyStep(db, "demo-cleanup", async () => {
				const { cleanUpDemo } = await import("./server/demo/cleanup");
				const { failed } = await cleanUpDemo();
				if (failed > 0) throw new Error(`${failed} workspaces could not be deleted`);
			});
		}
		// What workspaces have yet to hear about people who left. Both run, and either fails the step.
		await runDailyStep(db, "erasures", async () => {
			const results = await Promise.allSettled([
				retryErasures(db),
				retryMemberships(db),
				retryRelinks(db),
			]);
			for (const result of results) if (result.status === "rejected") throw result.reason;
		});
		// Connection rows have their own cleanup, including changes in the workspace object.
		await runDailyStep(db, "connections", () => sweepAllConnections());
		await runDailyStep(db, "prune", () => pruneExpired(db));
		// What a deleted workspace left, if its request couldn't finish it. Before the moves, which
		// can use up the run's subrequests.
		await runDailyStep(db, "workspace-deletions", () => retryWorkspaceDeletions(db));
		// Last, as a workspace it moves is paused for a few seconds.
		await runDailyStep(db, "moves", () => moveWorkspaces(db));
	},
} satisfies ExportedHandler<Cloudflare.Env>;
