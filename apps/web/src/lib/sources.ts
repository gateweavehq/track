import { sourceAction, sourceRestoreSchema } from "@gateweave/track-protocol";
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader, setResponseStatus } from "@tanstack/react-start/server";
import * as v from "valibot";
import { z } from "zod";
import { slug, valibot } from "#/lib/validate";

const workspace = z.string().min(1);

export const getSourceSettings = createServerFn({ method: "GET" })
	.validator(workspace)
	.handler(async ({ data }) => {
		const { readSources } = await import("#/server/sources");
		return readSources(data, getRequest());
	});

export const changeSource = createServerFn({ method: "POST" })
	.validator(valibot(v.object({ workspace: slug, action: sourceAction })))
	.handler(async ({ data }) => {
		const { editSource } = await import("#/server/sources");
		setResponseHeader("Cache-Control", "no-store");
		const result = await editSource(data.workspace, getRequest(), data.action);
		if (!result.ok && "retryAfter" in result && result.retryAfter !== undefined) {
			setResponseStatus(429);
			setResponseHeader("Retry-After", String(result.retryAfter));
		}
		return result;
	});

export const restoreSource = createServerFn({ method: "POST" })
	.validator(valibot(v.object({ workspace: slug, input: sourceRestoreSchema })))
	.handler(async ({ data }) => {
		const { restoreImportedSource } = await import("#/server/sources");
		return restoreImportedSource(data.workspace, getRequest(), data.input);
	});
