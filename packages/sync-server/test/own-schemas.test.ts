import { MALFORMED_TEXT } from "@gateweave/track-protocol";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { readApprovalReceiptJwks } from "../src/approval-receipt-keys";
import { backupStatements } from "../src/backup";
import { emailDeliveryId } from "../src/email-deliveries";
import { intakeRequest } from "../src/intake";
import { requesterReply } from "../src/requesters";
import { workspaceLink } from "../src/webhooks";
import { CASES } from "./cases/own-schemas";
import RECORDED from "./cases/own-schemas.json";

// sync-server's own input schemas moved from Zod to Valibot (AGT-391). `cases/own-schemas.json`
// holds what Zod answered for each input on main. Each schema must still decide the same and give
// the same output; of the messages, our own must stay word for word, while Valibot words its own
// (lengths, types, missing keys), as the protocol's twins do. None of these texts reaches a
// person or a client except a backup's, which stays word for word.

/** Messages we wrote; any other is the validation library's own wording. */
const OWN = new Set([
	"A backup only reads: SELECT, or PRAGMA table_list or table_info.",
	"One statement at a time.",
	MALFORMED_TEXT,
]);

const SCHEMAS: Record<string, v.GenericSchema> = {
	backupStatements,
	emailDeliveryId,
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

// The panels' refusals reach MCP clients word for word, and Valibot words its own checks
// differently, so they stay on Zod until those texts are kept too. Their cases wait here.
const WAITING = new Set(["openPanelInput", "getPanelInput", "submitPositionInput"]);

describe.each(Object.entries(CASES).filter(([name]) => !WAITING.has(name)))(
	"%s",
	(name, inputs) => {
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
				const own = (messages: string[]) => messages.filter((message) => OWN.has(message));
				const messages = after.issues?.map((issue) => issue.message) ?? [];
				expect(own(messages), label).toEqual(own(before.messages));
				// A backup's refusal lands in its catalog, so every message there stays as Zod wrote it.
				if (name === "backupStatements") expect(messages, label).toEqual(before.messages);
			});
		});
	},
);
