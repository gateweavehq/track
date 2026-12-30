import * as v from "valibot";
import { isWellFormedText, MALFORMED_TEXT } from "../text";

/** A string of user text, as `userText` in `../text`. */
export const userText = v.pipe(v.string(), v.check(isWellFormedText, MALFORMED_TEXT));
