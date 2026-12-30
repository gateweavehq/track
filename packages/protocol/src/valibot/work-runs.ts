import * as v from "valibot";
import { RUN_STATES, RUN_WAIT_REASONS, WORK_RUN_EXECUTORS } from "../source-limits";
import { plain } from "./issues";
import { maxChars, minChars } from "./length";
import { githubRepository } from "./sources";
import { userText } from "./text";
import { httpUrl } from "./urls";

const issue = v.pipe(v.string(), maxChars(64), v.regex(/^[A-Z][A-Z0-9]*-[1-9]\d*$/));
// Zod's `uuid`: RFC 9562 versions 1 to 8 and its variant, or the nil and max ids.
const id = v.pipe(
	v.string(),
	v.regex(
		/^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/,
	),
	v.toLowerCase(),
);
const REPORT_URL_MAX = 1024;
const executor = v.optional(v.picklist(WORK_RUN_EXECUTORS), "local-runner");
export const workRunToken = v.pipe(v.string(), v.regex(/^gwh_[A-Za-z0-9_-]{43}$/));
export const workRunTokenHash = v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/));

/** The fields of `registerWorkRunInput`, for a caller that adds its own. */
export const registerWorkRunEntries = {
	issue,
	repository: githubRepository,
	sourceId: v.pipe(v.string(), minChars(1), maxChars(64)),
	executor,
};
export const registerWorkRunInput = plain(v.strictObject(registerWorkRunEntries));

/** The fields of `findWorkRunInput`, for a caller that adds its own. */
export const findWorkRunEntries = { issue };
export const findWorkRunInput = plain(v.strictObject(findWorkRunEntries));

/** The fields of `reconcileWorkRunInput`, for a caller that adds its own. */
export const reconcileWorkRunEntries = {
	attemptId: id,
	state: v.picklist(["passed", "failed", "cancelled"]),
};
export const reconcileWorkRunInput = plain(v.strictObject(reconcileWorkRunEntries));

/** The fields of `claimWorkRunInput`, for a caller that adds its own. */
export const claimWorkRunEntries = {
	requestId: id,
	claimId: id,
	previousAttemptId: v.optional(id),
	executor,
};
export const claimWorkRunInput = plain(v.strictObject(claimWorkRunEntries));

const reportUrl = v.pipe(
	v.string(),
	maxChars(REPORT_URL_MAX),
	v.check((input) => httpUrl(input) !== undefined),
	v.transform((input) => httpUrl(input)?.href ?? input),
	v.check((link) => !/^https?:\/\/[^/]*@/.test(link), "Use a URL without credentials"),
	v.check((link) => link.length <= REPORT_URL_MAX, "Use a shorter URL"),
);

/** The fields of `reportWorkRunInput`, for a caller that adds its own. */
export const reportWorkRunEntries = {
	attemptId: id,
	sequence: v.pipe(
		v.number(),
		v.integer(),
		v.check((input: number) => Number.isSafeInteger(input)),
		v.minValue(1),
		v.maxValue(Number.MAX_SAFE_INTEGER),
	),
	state: v.picklist(RUN_STATES),
	progress: v.optional(v.pipe(userText, maxChars(200))),
	waitReason: v.optional(v.picklist(RUN_WAIT_REASONS)),
	waitDetail: v.optional(v.pipe(userText, maxChars(200))),
	url: v.optional(reportUrl),
};
export const reportWorkRunInput = plain(v.strictObject(reportWorkRunEntries));
