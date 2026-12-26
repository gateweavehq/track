import { MALFORMED_TEXT } from "@gateweave/track-protocol";
import { formatIssues } from "@gateweave/track-protocol/valibot";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { readApprovalReceiptJwks } from "../src/approval-receipt-keys";
import { backupStatements } from "../src/backup";
import { emailDeliveryId } from "../src/email-deliveries";
import { intakeRequest } from "../src/intake";
import { getPanelInput, openPanelInput, submitPositionInput } from "../src/panels";
import { requesterReply } from "../src/requesters";
import { workspaceLink } from "../src/webhooks";
import { CASES } from "./cases/own-schemas";
import RECORDED from "./cases/own-schemas.json";

// sync-server's own input schemas moved from Zod to Valibot (AGT-391). `cases/own-schemas.json`
// holds what Zod answered for each input on main. Each schema must still decide the same and give
// the same output. Where a person or a client reads the refusal (a backup's catalog, a panel's
// MCP answer), every word of it stays. Elsewhere our own messages stay word for word, while
// Valibot words its own (lengths, types, missing keys), as the protocol's twins do.

/** Messages we wrote; any other is the validation library's own wording. */
const OWN = new Set([
	"Seats must be unique",
	"A backup only reads: SELECT, or PRAGMA table_list or table_info.",
	"One statement at a time.",
	MALFORMED_TEXT,
]);

/** Schemas whose refusal reaches a person or a client as text. */
const WORD_FOR_WORD = new Set([
	"backupStatements",
	"openPanelInput",
	"getPanelInput",
	"submitPositionInput",
]);

const SCHEMAS: Record<string, v.GenericSchema> = {
	backupStatements,
	emailDeliveryId,
	openPanelInput,
	getPanelInput,
	submitPositionInput,
	requesterReply,
	intakeRequest,
	workspaceLink,
};

type Recorded =
	| { success: true; output: unknown }
	| { success: false; messages: string[]; text: string }
	| { output: unknown };

const recorded = RECORDED as Record<string, Recorded[]>;

/** What `JSON.stringify` keeps of a value, as the recording stored it. */
const asStored = (value: unknown): unknown => JSON.parse(JSON.stringify(value) ?? "null");

describe.each(Object.entries(CASES))("%s", (name, inputs) => {
	it("answers every recorded input as Zod did", () => {
		expect(recorded[name]).toHaveLength(inputs.length);
		inputs.forEach((input, index) => {
			const before = recorded[name]?.[index];
			const label = `${name}[${index}]`;
			if (name === "approvalConfiguration") {
				expect(asStored(readApprovalReceiptJwks(input as string)), label).toEqual(
					before && "output" in before ? before.output : undefined,
				);
				return;
			}
			const schema = SCHEMAS[name];
			if (!schema || !before || !("success" in before))
				throw new Error(`No recording for ${label}`);
			const after = v.safeParse(schema, input);
			expect(after.success, label).toBe(before.success);
			if (before.success) {
				expect(asStored(after.output), label).toEqual(before.output);
				return;
			}
			const messages = after.issues?.map((issue) => issue.message) ?? [];
			if (WORD_FOR_WORD.has(name)) {
				expect(messages, label).toEqual(before.messages);
				expect(formatIssues(after.issues ?? []), label).toBe(before.text);
				return;
			}
			const own = (list: string[]) => list.filter((message) => OWN.has(message));
			expect(own(messages), label).toEqual(own(before.messages));
		});
	});
});
