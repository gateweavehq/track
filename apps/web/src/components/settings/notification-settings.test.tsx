import { DEFAULT_NOTIFICATIONS } from "@gateweave/track-protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmailNote } from "./notification-settings";

const note = (email: "off" | "unverified", push: string | null) =>
	renderToStaticMarkup(
		createElement(EmailNote, {
			data: { settings: DEFAULT_NOTIFICATIONS, email, address: "maya@example.com", push },
		}),
	);

describe("what the settings say where no email goes", () => {
	it.each(["off", "unverified"] as const)("says that push still does, with email %s", (email) => {
		expect(note(email, "key")).toContain("on devices with push on");
		expect(note(email, "key")).not.toContain("inbox alone");
		expect(note(email, null)).not.toContain("push");
	});
});
