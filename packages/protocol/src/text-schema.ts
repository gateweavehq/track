import { z } from "zod";
import { isWellFormedText, MALFORMED_TEXT } from "./text";

/** A string of user text. Every free-text field of the protocol starts from it. */
export const userText = z.string().refine(isWellFormedText, MALFORMED_TEXT);
