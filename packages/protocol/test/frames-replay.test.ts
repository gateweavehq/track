import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	archivedIssuesPageRequest,
	archivedIssuesRequest,
	clientMessage,
	issueDetailsRequest,
	mutationSchema,
	rulePreviewRequest,
} from "../src";

/**
 * Frames a client of the current release (protocol 38, before the move to Valibot) sent: every
 * socket frame, mutation and read the release's own sync-server suite sent its Durable Object at
 * a436d4c, recorded there with what its Zod schemas answered. `same` marks an output equal to
 * its input. The new schemas must understand each the same way: old clients keep working.
 */
interface Frame {
	schema: keyof typeof schemas;
	input: unknown;
	ok: boolean;
	output?: unknown;
	same?: true;
	messages?: string[];
}

const schemas = {
	archivedIssuesPageRequest,
	archivedIssuesRequest,
	issueDetailsRequest,
	rulePreviewRequest,
	mutation: mutationSchema,
	clientMessage,
};

// Node's own modules and URL, typed here because the protocol's tsconfig knows neither Node nor
// the DOM, as `valibot/sources.ts` types URL.
declare const URL: { new (input: string, base: string): object };
const { readFileSync } = (await import(`node:${"fs"}`)) as {
	readFileSync(path: object): Uint8Array;
};
const { gunzipSync } = (await import(`node:${"zlib"}`)) as {
	gunzipSync(data: Uint8Array): { toString(): string };
};

const frames: Frame[] = JSON.parse(
	gunzipSync(
		readFileSync(new URL("fixtures/frames-v38.json.gz", (import.meta as { url: string }).url)),
	).toString(),
);

describe("frames a protocol 38 client sent", () => {
	it("are all here", () => {
		expect(frames.length).toBe(4742);
		expect(new Set(frames.map((frame) => frame.schema)).size).toBe(6);
	});

	it("get the same answer from the Valibot schemas", () => {
		for (const frame of frames) {
			const label = `${frame.schema} ${JSON.stringify(frame.input).slice(0, 300)}`;
			const result = v.safeParse(schemas[frame.schema], frame.input);
			expect(result.success, label).toBe(frame.ok);
			if (result.success) {
				// The recording went through JSON, which drops keys whose value is undefined; so does this.
				expect(JSON.parse(JSON.stringify(result.output)), label).toStrictEqual(
					frame.same ? frame.input : frame.output,
				);
			} else {
				// Our own messages come back word for word; Valibot words the rest.
				const kept = result.issues.map((issue) => issue.message);
				for (const message of frame.messages ?? [])
					if (!/^(Invalid|Too|Expected|Unrecognized)/.test(message))
						expect(kept, label).toContain(message);
			}
		}
	});
});
