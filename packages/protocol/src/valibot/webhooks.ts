import * as v from "valibot";
import { WEBHOOK_EVENTS } from "../webhook-events";
import { plain } from "./issues";
import { maxChars, minChars } from "./length";
import { codePoints, httpUrl } from "./urls";

const URL_MESSAGE = "Enter an http or https URL";

/**
 * Zod's `url({ error })` gives its message for a missing or non-string URL too. Valibot words a
 * missing key itself, so the entry starts optional with a default that is missing: the checks then
 * run on `undefined` and refuse it in our words.
 */
const webhookUrl = v.pipe(
	v.optional(v.unknown(), () => undefined),
	v.check((input) => typeof input === "string" && httpUrl(input) !== undefined, URL_MESSAGE),
	v.check(
		(input) => typeof input !== "string" || codePoints(input.trim()) <= 2048,
		"The URL is too long",
	),
	v.transform((input) => (input as string).trim()),
);

const webhookEvents = v.pipe(
	v.array(v.picklist(WEBHOOK_EVENTS)),
	v.minLength(1, "Choose at least one event"),
	v.transform((events) => WEBHOOK_EVENTS.filter((event) => events.includes(event))),
);

const optionalId = v.nullable(v.pipe(v.string(), minChars(1), maxChars(64)));

/** What making a webhook takes, as `webhookInput` in `../webhooks`. */
export const webhookInput = plain(
	v.object({ url: webhookUrl, events: webhookEvents, teamId: optionalId, agentId: optionalId }),
);

/** What changing a webhook takes, as `webhookPatch` in `../webhooks`. */
export const webhookPatch = plain(
	v.object({
		url: v.optional(webhookUrl),
		events: v.optional(webhookEvents),
		teamId: v.optional(optionalId),
		agentId: v.optional(optionalId),
		active: v.optional(v.boolean()),
	}),
);
