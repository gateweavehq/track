import * as v from "valibot";
import { maxChars } from "./length";

/**
 * A GitHub repository as `owner/name`, in one spelling, as `githubRepository` in `../sources`.
 * Zod's `max` counts code points, so the twin uses `maxChars` rather than Valibot's `maxLength`.
 */
export const githubRepository = v.pipe(
	v.string(),
	v.trim(),
	v.toLowerCase(),
	maxChars(200),
	v.regex(/^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/),
);
