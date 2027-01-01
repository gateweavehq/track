import { describe, expect, it } from "vitest";
import {
	DIGEST_SECTIONS,
	type DigestEntry,
	inboxDigestEmail,
	invitationEmail,
	passwordResetEmail,
	passwordTriesSpentEmail,
	requestDecisionEmail,
	verificationEmail,
} from "./templates";

const DAY = 24 * 60 * 60 * 1000;

describe("requestDecisionEmail", () => {
	it("R11: quotes the whole attribution at the end of a full-length reply", () => {
		const disclosure = "Drafted by an AI agent (Triage) and approved by a team member.";
		const reply = `${"x".repeat(4000 - disclosure.length - 3)}…\n\n${disclosure}`;
		const email = requestDecisionEmail({
			workspace: "Acme",
			team: "Engineering",
			title: "Export to PDF",
			accepted: false,
			reply,
		});
		expect(email.text).toContain(`…\n> \n> ${disclosure}`);
		expect(email.html).toContain(`…\n\n${disclosure}</p>`);
	});

	it("says what the team decided, with the reply to a decline, and links nowhere", () => {
		const declined = requestDecisionEmail({
			workspace: "Acme",
			team: "Engineering",
			title: "Export <to> PDF",
			accepted: false,
			reply: "Not this year.\r\nAsk [@Olivia](mention:u-1) later.",
		});
		expect(declined.subject).toBe("Your request was declined: Export <to> PDF");
		expect(declined.text).toContain('Engineering at Acme declined your request "Export <to> PDF".');
		expect(declined.text).toContain("> Not this year.\n> Ask @Olivia later.");
		expect(declined.html).toContain("Export &lt;to&gt; PDF");
		expect(declined.html).not.toContain("<a ");

		const accepted = requestDecisionEmail({
			workspace: "Acme",
			team: "Engineering",
			title: "Export to PDF",
			accepted: true,
			reply: null,
		});
		expect(accepted.subject).toBe("Your request was accepted: Export to PDF");
		expect(accepted.text).toContain("accepted your request");
		expect(accepted.text).not.toContain(">");
	});
});

describe("invitationEmail", () => {
	const now = Date.UTC(2026, 9, 28);
	const base = {
		inviter: { name: "Maya Chen", email: "maya@example.com" },
		workspace: "Acme",
		url: "https://track.example.com/invite/abc?x=1&y=2",
		expiresAt: now + 7 * DAY,
		now,
	};

	it("says who invited whom to what, and links to the invitation", () => {
		const email = invitationEmail(base);
		expect(email.subject).toBe("Maya Chen invited you to Acme on Gateweave Track");
		expect(email.text).toContain("Maya Chen (maya@example.com)");
		expect(email.text).toContain(base.url);
		expect(email.text).toContain("expires in 7 days");
		expect(email.html).toContain('href="https://track.example.com/invite/abc?x=1&amp;y=2"');
	});

	it("escapes names in HTML and keeps them to one short line", () => {
		const email = invitationEmail({
			...base,
			inviter: { name: "Mallory\r\nBcc: everyone", email: "m@example.com" },
			workspace: `<img src=x onerror=alert(1)> ${"very ".repeat(30)}long`,
		});
		expect(email.subject).not.toMatch(/[\r\n]/);
		expect(email.subject).toContain("Mallory Bcc: everyone invited you to");
		expect(email.subject).toContain("…");
		expect(email.html).not.toContain("<img");
		expect(email.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
	});

	it("counts down to a day, never zero", () => {
		const email = invitationEmail({ ...base, expiresAt: now + 3 * 60 * 60 * 1000 });
		expect(email.text).toContain("expires in 1 day.");
	});
});

describe("passwordResetEmail", () => {
	it("links to the reset and says what happens", () => {
		const url = "https://track.example.com/api/auth/reset-password/token?callbackURL=%2Freset";
		const email = passwordResetEmail({ url });
		expect(email.subject).toBe("Reset your Gateweave Track password");
		expect(email.text).toContain(url);
		expect(email.text).toContain("signs you out on every device");
		expect(email.html).toContain(`href="${url}"`);
	});
});

describe("passwordTriesSpentEmail", () => {
	it("names the account, says it is refused for now and what to do, and links nowhere", () => {
		const email = passwordTriesSpentEmail({ email: "ada@example.com" });
		expect(email.subject).toBe("Too many tries at your Gateweave Track password");
		expect(email.text).toContain("ada@example.com");
		expect(email.text).toContain("even if it is the right one");
		expect(email.text).toContain("Sign out everywhere");
		// Someone who reads this may be under attack, and a link would teach them to follow one.
		expect(email.text).not.toContain("http");
		expect(email.html).not.toContain("href");
	});
});

describe("verificationEmail", () => {
	it("links to the verification and says how long it works", () => {
		const url = "https://track.example.com/verify-email?callbackURL=%2Finvite#t";
		const email = verificationEmail({ url });
		expect(email.subject).toBe("Verify your email for Gateweave Track");
		expect(email.text).toContain(url);
		expect(email.text).toContain("24 hours");
		expect(email.html).toContain(`href="${url.replaceAll("&", "&amp;")}"`);
	});
});

describe("inboxDigestEmail", () => {
	const entry: DigestEntry = {
		key: "ENG-12",
		title: "Export issues as CSV",
		url: "https://track.example.com/acme/issue/ENG-12",
		event: { type: "assigned" },
		actor: "Maya Chen",
		actorIsAgent: false,
		unread: 1,
		comment: null,
		statusName: null,
	};
	const base = {
		workspace: "Acme",
		inboxUrl: "https://track.example.com/acme/inbox",
		settingsUrl: "https://track.example.com/acme/settings/notifications",
	};

	it("names the one piece of news in the subject, and links to the issue and the settings", () => {
		const email = inboxDigestEmail({ ...base, items: [entry] });
		expect(email.subject).toBe("Maya Chen assigned you ENG-12: Export issues as CSV");
		expect(email.text).toContain("ENG-12 Export issues as CSV\nMaya Chen assigned you ENG-12");
		expect(email.text).toContain(entry.url);
		expect(email.text).toContain(`notification settings: ${base.settingsUrl}`);
		expect(email.html).toContain(`href="${entry.url}"`);
		expect(email.html).toContain(`href="${base.inboxUrl}"`);
		expect(email.html).toContain(`href="${base.settingsUrl}"`);
	});

	it("R13: identifies the agent whose comment is quoted and leaves a person’s name as written", () => {
		const comment = {
			...entry,
			event: { type: "comment", commentId: "c1" } as const,
			comment: "Ship it",
		};
		for (const [actorIsAgent, byline] of [
			[true, "Maya Chen (agent)"],
			[false, "Maya Chen"],
		] as const) {
			const email = inboxDigestEmail({ ...base, items: [{ ...comment, actorIsAgent }] });
			expect(email.subject).toBe(`${byline} commented on ENG-12: Export issues as CSV`);
			expect(email.text).toContain(`${byline} commented on ENG-12\n> Ship it`);
			expect(email.html).toContain(`${byline} commented on ENG-12</p>`);
		}
	});

	it("counts the news, and says what each was", () => {
		const email = inboxDigestEmail({
			...base,
			items: [
				{ ...entry, event: { type: "comment", commentId: "c1" }, comment: "Ship it", unread: 3 },
				{
					...entry,
					key: "ENG-13",
					event: { type: "status", from: "todo", to: "qa" },
					statusName: "Ready for QA",
				},
				{ ...entry, key: "ENG-14", event: { type: "unassigned" } },
				{
					...entry,
					key: "ENG-15",
					actor: "Triage",
					actorIsAgent: true,
					event: { type: "proposal", proposalId: "p1", change: { type: "priority", to: 1 } },
				},
			],
		});
		expect(email.subject).toBe("4 updates in Acme");
		expect(email.text).toContain("Maya Chen commented on ENG-12 · 3 updates\n> Ship it");
		expect(email.text).toContain("Maya Chen moved ENG-13 to Ready for QA");
		expect(email.text).toContain("Maya Chen unassigned you from ENG-14");
		expect(email.text).toContain("Triage (agent) proposed a change to ENG-15");
	});

	it("tells of mentions with the comment, and of due dates by the day", () => {
		const email = inboxDigestEmail({
			...base,
			items: [
				{
					...entry,
					event: { type: "mention", commentId: "c1" },
					comment: "Thoughts, @Lena?",
				},
				{ ...entry, key: "ENG-13", event: { type: "mention", commentId: null } },
				{ ...entry, key: "ENG-14", actor: "Track", event: { type: "due", on: "2026-10-31" } },
			],
		});
		expect(email.text).toContain("Maya Chen mentioned you in ENG-12\n> Thoughts, @Lena?");
		expect(email.text).toContain("Maya Chen mentioned you in ENG-13\n");
		expect(email.text).toContain("ENG-14 is due Saturday, October 31\n");

		const due = inboxDigestEmail({
			...base,
			items: [{ ...entry, event: { type: "due", on: "2026-11-02" } }],
		});
		expect(due.subject).toBe("ENG-12: Export issues as CSV is due Monday, November 2");
	});

	it("says a new request came, with no one's name on a stranger's words", () => {
		const email = inboxDigestEmail({
			...base,
			items: [{ ...entry, actor: "Someone", event: { type: "request" } }],
		});
		expect(email.subject).toBe("New request ENG-12: Export issues as CSV");
		expect(email.text).toContain("New request ENG-12\n");
	});

	it("keeps a request's title short and on one line in the subject, and escapes it", () => {
		const email = inboxDigestEmail({
			...base,
			items: [
				{
					...entry,
					title: `<b>Win</b>\r\nBcc: everyone@example.com ${"x".repeat(200)}`,
					event: { type: "request" },
				},
			],
		});
		expect(email.subject).not.toMatch(/[\r\n]/);
		expect(email.subject.length).toBeLessThan(120);
		expect(email.html).not.toContain("<b>Win</b>");
		expect(email.html).toContain("&lt;b&gt;Win&lt;/b&gt;");
	});

	it("escapes what members typed, and keeps it short", () => {
		const email = inboxDigestEmail({
			...base,
			workspace: "Acme\r\nBcc: everyone",
			items: [
				{
					...entry,
					title: "<script>alert(1)</script>",
					event: { type: "comment", commentId: "c1" },
					comment: `<img src=x> ${"word ".repeat(100)}`,
				},
			],
		});
		expect(email.subject).not.toMatch(/[\r\n]/);
		expect(email.html).not.toContain("<script>");
		expect(email.html).not.toContain("<img src=x>");
		expect(email.html).toContain("&lt;script&gt;");
		const quote = email.text.split("\n").find((line) => line.startsWith("> "));
		expect(quote?.length).toBeLessThanOrEqual(282);
		expect(quote?.endsWith("…")).toBe(true);
	});

	it("lists at most a set number of items, and counts the rest as waiting in the inbox", () => {
		const items = Array.from({ length: DIGEST_SECTIONS + 5 }, (_, n) => ({
			...entry,
			key: `ENG-${n + 1}`,
			url: `https://track.example.com/acme/issue/ENG-${n + 1}`,
		}));
		const email = inboxDigestEmail({ ...base, items });
		expect(email.subject).toBe(`${DIGEST_SECTIONS + 5} updates in Acme`);
		expect(email.text).toContain(`ENG-${DIGEST_SECTIONS} Export`);
		expect(email.text).not.toContain(`ENG-${DIGEST_SECTIONS + 1} Export`);
		expect(email.text).toContain("5 more updates are in your inbox.");
	});
});

describe("what a stranger typed, in the email about a decision", () => {
	it("does not link, while a link the team wrote in its reply stays", () => {
		const email = requestDecisionEmail({
			workspace: "Acme",
			team: "Support",
			title: "Read https://evil.example/now and www.evil.example",
			accepted: false,
			reply: "See https://acme.example/help",
		});
		expect(email.subject).not.toMatch(/https:\/\/|evil\.example|www\./);
		expect(email.text).not.toContain("evil.example");
		expect(email.text).toContain("https://acme.example/help");
	});
});
