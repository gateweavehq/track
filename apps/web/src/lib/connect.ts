import { SOURCE_THRESHOLDS } from "@gateweave/track-protocol";
import { createIsomorphicFn, createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import * as v from "valibot";
import { rejectArrays, serverInput } from "./server-input";

export type { Approval, ConnectOffer } from "#/server/connect";

// The page at /connect/agent (routes/connect.agent.tsx). The server modules are imported inside
// the handlers, so none of it reaches the browser.

export const rawConnectQuery = createIsomorphicFn()
	.server(() => new URL(getRequest().url).search)
	.client(() => window.location.search);

const query = v.pipe(v.string(), v.maxCodePoints(8192));

/** What the page shows: the request, checked, and the workspaces the person may add an agent to. */
export const getConnectOffer = createServerFn({ method: "GET" })
	.validator(serverInput(query))
	.handler(async ({ data }) => {
		const { connectOffer } = await import("#/server/connect");
		return connectOffer(data, getRequest());
	});

/** The teams of a workspace the person is an owner or admin of, for the choice of one. */
export const getConnectTeams = createServerFn({ method: "GET" })
	.validator(serverInput(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64))))
	.handler(async ({ data }) => {
		const { connectTeams } = await import("#/server/connect");
		return connectTeams(data, getRequest());
	});

/**
 * Allow or Cancel. Everything is checked again from the page's own query, and the answer is only
 * where to go next: the secrets are for the asking server, which fetches them with the code.
 */
export const approveAgentConnection = createServerFn({ method: "POST" })
	.validator(
		serverInput(
			rejectArrays(
				v.object({
					query,
					decision: v.picklist(["allow", "cancel"]),
					workspace: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)),
					teamId: v.nullable(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64))),
					name: v.pipe(v.string(), v.maxCodePoints(200)),
				}),
			),
		),
	)
	.handler(async ({ data }) => {
		const { decideConnection } = await import("#/server/connect");
		return decideConnection(data, getRequest());
	});

export const getSourceConnectOffer = createServerFn({ method: "GET" })
	.validator(serverInput(query))
	.handler(async ({ data }) => {
		const { sourceConnectOffer } = await import("#/server/connect");
		return sourceConnectOffer(data, getRequest());
	});

export const getSourceConnectChoices = createServerFn({ method: "GET" })
	.validator(serverInput(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64))))
	.handler(async ({ data }) => {
		const { sourceConnectChoices } = await import("#/server/connect");
		return sourceConnectChoices(data, getRequest());
	});

export const approveSourceConnection = createServerFn({ method: "POST" })
	.validator(
		serverInput(
			rejectArrays(
				v.object({
					query,
					decision: v.picklist(["allow", "cancel"]),
					workspace: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)),
					teamId: v.pipe(v.string(), v.maxCodePoints(64)),
					lowestSeverity: v.picklist(SOURCE_THRESHOLDS),
					closeWhenCleared: v.boolean(),
					assigneeId: v.nullable(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64))),
				}),
			),
		),
	)
	.handler(async ({ data }) => {
		const { decideSourceConnection } = await import("#/server/connect");
		return decideSourceConnection(data, getRequest());
	});
