import type { TestProject } from "vitest/node";
import { unstable_startWorker } from "wrangler";

declare module "vitest" {
	export interface ProvidedContext {
		/** Origin of the test worker. */
		syncUrl: string;
	}
}

export default async function setup(project: TestProject) {
	const worker = await unstable_startWorker({
		config: "test/worker/wrangler.jsonc",
		dev: {
			server: { hostname: "127.0.0.1", port: 0 },
			inspector: false,
			logLevel: "warn",
			watch: false,
			// Every run starts empty. Kept objects would wake for their alarms on the next run and
			// fail to migrate once a schema change replaces a migration they recorded.
			persist: false,
		},
	});
	try {
		await worker.ready;
		const origin = (await worker.url).origin;
		// The listener can be ready before the first workspace snapshot completes. Use a separate
		// workspace for readiness so each test still opens its own fresh workspace.
		const snapshot = await fetch(`${origin}/as/alice/api/sync/worker-readiness/snapshot`, {
			signal: AbortSignal.timeout(15_000),
		});
		if (!snapshot.ok) throw new Error(`Worker readiness snapshot failed: ${snapshot.status}`);
		await snapshot.arrayBuffer();
		project.provide("syncUrl", origin);
	} catch (error) {
		await worker.dispose();
		throw error;
	}
	return () => worker.dispose();
}
