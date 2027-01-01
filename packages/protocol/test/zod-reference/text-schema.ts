// Frozen copy of src/text-schema.ts as it was before the move to Valibot (AGT-391), kept only so
// valibot-parity.test.ts can hold the Valibot schemas to what these answered. Do not import it
// from src.

import { z } from "zod";
import { isWellFormedText, MALFORMED_TEXT } from "../../src/text";

/** A string of user text. Every free-text field of the protocol starts from it. */
export const userText = z.string().refine(isWellFormedText, MALFORMED_TEXT);
