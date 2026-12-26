import * as v from "valibot";

// Zod 4's own sources, copied so the twin answers as z.iso.datetime does: the date part refuses
// a day that does not exist, leap years included, and a qualified time needs seconds.
const dateSource = String.raw`(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))`;
const hhmm = String.raw`(?:[01]\d|2[0-3]):[0-5]\d`;
const offset = String.raw`([+-](?:[01]\d|2[0-3]):[0-5]\d)`;

/** z.iso.datetime({ offset: true }): seconds are required, fractions allowed, Z or an offset. */
const isoDatetimeOffset = new RegExp(
	`^${dateSource}T(?:${hhmm}:[0-5]\\d(?:\\.\\d+)?(?:Z|${offset}))$`,
);

/** A date and time as `z.iso.datetime({ offset: true })` reads one. */
export const isoDateTimeOffset = v.pipe(v.string(), v.regex(isoDatetimeOffset));
