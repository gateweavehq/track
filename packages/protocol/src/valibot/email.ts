import * as v from "valibot";

// Zod's own practical email expression (zod/v4/core/regexes), so an address answers here as it
// does there: a domain in punycode, a hyphen at a label's end, an apostrophe in the local part.
const ZOD_EMAIL =
	/^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

/** An email address as Zod reads one; Valibot's own email is narrower. */
export function email() {
	return v.pipe(v.string(), v.regex(ZOD_EMAIL));
}
