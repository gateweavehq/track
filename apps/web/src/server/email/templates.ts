import {
	cutText,
	type InboxEvent,
	MAX_REQUESTER_QUOTE_LENGTH,
	mentionsAsText,
} from "@gateweave/track-protocol";
import { withoutLinks } from "../../lib/web-address";
import type { Email } from "./mailer";

/** An email before it is addressed. */
export type Message = Omit<Email, "to">;

const PRODUCT = "Gateweave Track";
const DAY = 24 * 60 * 60 * 1000;

export function passwordResetEmail({ url }: { url: string }): Message {
	return compose({
		subject: `Reset your ${PRODUCT} password`,
		heading: "Reset your password",
		body: [
			`Someone asked to reset the password of your ${PRODUCT} account. If it was you, choose a new password below. The link works for one hour, once.`,
			"Resetting it signs you out on every device.",
		],
		action: { label: "Choose a new password", url },
		footer: "If you did not ask for this, ignore this email. Your password stays as it is.",
	});
}

export function verificationEmail({ url }: { url: string }): Message {
	return compose({
		subject: `Verify your email for ${PRODUCT}`,
		heading: "Verify your email",
		body: [
			`Confirm that this address is yours to finish setting up your ${PRODUCT} account. Workspaces you are invited to need it before you can join. The link opens a page with a button that confirms it, and works for 24 hours.`,
		],
		action: { label: "Verify email", url },
		footer: `If you did not create a ${PRODUCT} account, do not confirm it. You can ignore this email.`,
	});
}

export function invitationEmail({
	inviter,
	workspace,
	url,
	expiresAt,
	now = Date.now(),
}: {
	inviter: { name: string; email: string };
	workspace: string;
	url: string;
	expiresAt: number;
	now?: number;
}): Message {
	// Names are typed by whoever sends the invitation, so they are kept short, on one line and
	// without a link.
	const name = withoutLinks(clip(inviter.name, 60));
	const space = withoutLinks(clip(workspace, 60));
	const days = Math.max(1, Math.round((expiresAt - now) / DAY));
	return compose({
		subject: `${name} invited you to ${space} on ${PRODUCT}`,
		heading: `Join ${space}`,
		body: [
			`${name} (${inviter.email}) invited you to the ${space} workspace on ${PRODUCT}, an issue tracker.`,
		],
		action: { label: `Join ${space}`, url },
		footer: `The invitation works only for this email address and expires in ${days} ${days === 1 ? "day" : "days"}. If you were not expecting it, ignore this email.`,
	});
}

export function passwordChangedEmail({ email }: { email: string }): Message {
	return compose({
		subject: `Your ${PRODUCT} password was changed`,
		heading: "Your password was changed",
		body: [
			`The password of the ${PRODUCT} account for ${email} was changed, from a session signed in to it. Every other session of this account is signed out.`,
		],
		footer:
			"If this was not you, reset your password from the sign-in page, which signs everyone else out, and tell whoever runs this server.",
	});
}

export function passwordTriesSpentEmail({ email }: { email: string }): Message {
	return compose({
		subject: `Too many tries at your ${PRODUCT} password`,
		heading: "Too many tries at your password",
		body: [
			`Someone signed in to the ${PRODUCT} account for ${email} has tried a password too many times lately. For now a password offered from a signed-in session is refused, even if it is the right one, so it can't be changed in account settings. Signing in still works, and this comes back by itself, a little at a time.`,
		],
		footer:
			'If this was not you, someone may have a copy of a session. Choose "Sign out everywhere" in your account settings, which asks for no password. If you have a password, reset it from the sign-in page. Then tell whoever runs this server.',
	});
}

/** Unread news on one issue, as an inbox digest lists it. */
export function accountDeletedEmail({ email }: { email: string }): Message {
	return compose({
		subject: `Your ${PRODUCT} account was deleted`,
		heading: "Your account was deleted",
		body: [
			`The ${PRODUCT} account for ${email} has been deleted, from a session signed in to it. It cannot be brought back.`,
			'Workspaces keep what you wrote in them, under "Deleted member". Your name, address and picture are gone from them.',
		],
		footer:
			"If this was not you, someone else had your password or a recent session. Tell whoever runs this server.",
	});
}

export interface DigestEntry {
	key: string;
	title: string;
	url: string;
	event: InboxEvent;
	/** Who caused the newest event. */
	actor: string;
	actorIsAgent: boolean;
	unread: number;
	/** The text of the comment, or of the one that mentions them, with mentions as `@Name`. */
	comment: string | null;
	/** What the issue's team calls the status a status event moved it to. */
	statusName: string | null;
}

/** The most items one digest lists; the rest are counted and wait in the inbox. */
export const DIGEST_SECTIONS = 20;

/** News a person left unread in a workspace's inbox. */
export function inboxDigestEmail({
	workspace,
	items,
	inboxUrl,
	settingsUrl,
}: {
	workspace: string;
	items: DigestEntry[];
	inboxUrl: string;
	settingsUrl: string;
}): Message {
	// Titles, names and comments are typed by members, and a request's title by anyone who can
	// reach its form or address, so they are kept short and on one line.
	const space = clip(workspace, 60);
	const [only] = items;
	const subject =
		items.length === 1 && only
			? newsLine(only, `${only.key}: ${clip(only.title, 80)}`)
			: `${items.length} updates in ${space}`;
	// One change to many issues can leave many items; the inbox holds them all.
	const shown = items.slice(0, DIGEST_SECTIONS);
	const more = items.length - shown.length;
	const sections = shown.map((item) => {
		const title = `${item.key} ${clip(item.title, 120)}`;
		const line = newsLine(item, item.key) + (item.unread > 1 ? ` · ${item.unread} updates` : "");
		const quote = item.comment === null ? null : clip(item.comment, 280);
		const quoteHtml = quote
			? `\n<p style="margin:8px 0 0;padding-left:12px;border-left:3px solid #e5e5e5;color:#404040">${escapeHtml(quote)}</p>`
			: "";
		return {
			text: [title, line, ...(quote ? [`> ${quote}`] : []), item.url].join("\n"),
			html: `<div style="margin:0 0 16px;padding:12px 16px;border:1px solid #e5e5e5;border-radius:6px">
<p style="margin:0"><a href="${escapeHtml(item.url)}" style="color:#171717;font-weight:600;text-decoration:none">${escapeHtml(title)}</a></p>
<p style="margin:4px 0 0;font-size:13px;color:#525252">${escapeHtml(line)}</p>${quoteHtml}
</div>`,
		};
	});
	return compose({
		subject,
		heading: `Unread in ${space}`,
		body: [],
		sections:
			more > 0
				? [
						...sections,
						{
							text: `${more} more ${more === 1 ? "update is" : "updates are"} in your inbox.`,
							html: `<p style="margin:0 0 16px;color:#525252">${more} more ${more === 1 ? "update is" : "updates are"} in your inbox.</p>`,
						},
					]
				: sections,
		action: { label: "Open your inbox", url: inboxUrl },
		footer:
			"You get this because news waited unread in your inbox for 10 minutes. Choose what reaches your email in your",
		footerLink: { label: "notification settings", url: settingsUrl },
	});
}

/**
 * Tells whoever filed a request through a team's form or by email what the team decided, with
 * the reply that came with a decline. They are not a member, so there is nothing to open.
 */
export function requestDecisionEmail({
	workspace,
	team,
	title,
	accepted,
	reply,
	replies = false,
}: {
	workspace: string;
	team: string;
	title: string;
	accepted: boolean;
	reply: string | null;
	/** Whether a reply to this email reaches the team, as a comment on the request. */
	replies?: boolean;
}): Message {
	// The names and the title go to an address somebody typed into a form, so none of them links.
	const who = `${withoutLinks(clip(team, 60))} at ${withoutLinks(clip(workspace, 60))}`;
	const request = withoutLinks(clip(title, 120));
	const decided = accepted ? "accepted" : "declined";
	// Mentions name members by id; a requester only needs the names.
	const text = reply ? mentionsAsText(reply).replace(/\r\n?/g, "\n").trim() : "";
	const answer =
		text.length > MAX_REQUESTER_QUOTE_LENGTH
			? `${cutText(text, MAX_REQUESTER_QUOTE_LENGTH - 1)}…`
			: text || null;
	return compose({
		subject: `Your request was ${decided}: ${request}`,
		heading: `Your request was ${decided}`,
		body: [
			accepted
				? `${who} accepted your request "${request}" and will take it on.`
				: `${who} declined your request "${request}".`,
		],
		sections: answer
			? [
					{
						text: answer
							.split("\n")
							.map((line) => `> ${line}`)
							.join("\n"),
						html: `<p style="margin:0 0 16px;padding-left:12px;border-left:3px solid #e5e5e5;color:#404040;white-space:pre-wrap">${escapeHtml(answer)}</p>`,
					},
				]
			: [],
		footer: replies
			? "You get this because you sent this request through the team's form or by email. Reply to this email to add to your request; the team sees your reply on it."
			: "You get this because you sent this request through the team's form or by email. It is the only email about it.",
	});
}

/** One line on what happened to an issue, as the inbox email and a push notification say it. */
export function newsLine(
	item: Pick<DigestEntry, "event" | "actor" | "actorIsAgent" | "statusName">,
	issue: string,
): string {
	const actor = clip(item.actor, 60) + (item.actorIsAgent ? " (agent)" : "");
	switch (item.event.type) {
		case "assigned":
			return `${actor} assigned you ${issue}`;
		case "unassigned":
			return `${actor} unassigned you from ${issue}`;
		case "comment":
			return `${actor} commented on ${issue}`;
		case "status":
			return `${actor} moved ${issue} to ${clip(item.statusName ?? item.event.to, 60)}`;
		case "proposal":
			return `${actor} proposed a change to ${issue}`;
		case "mention":
			return `${actor} mentioned you in ${issue}`;
		case "due":
			return `${issue} is due ${dueDay(item.event.on)}`;
		case "intake":
			return `${actor} ${item.event.accepted ? "accepted" : "declined"} the request ${issue}`;
		case "request":
			return `New request ${issue}`;
	}
}

const DUE_DAY = new Intl.DateTimeFormat("en-US", {
	weekday: "long",
	month: "long",
	day: "numeric",
	timeZone: "UTC",
});

/** "Saturday, October 31": the day itself, whatever the reader's time zone. */
function dueDay(day: string): string {
	const at = Date.parse(`${day}T00:00:00Z`);
	return Number.isNaN(at) ? day : DUE_DAY.format(at);
}

function compose({
	subject,
	heading,
	body,
	sections = [],
	action,
	footer,
	footerLink,
}: {
	subject: string;
	heading: string;
	body: string[];
	/** Blocks after the body, such as the issues of a digest. */
	sections?: { text: string; html: string }[];
	/** The button; left out for someone with nothing to open, such as a requester. */
	action?: { label: string; url: string };
	footer: string;
	/** A link that ends the footer's sentence. */
	footerLink?: { label: string; url: string };
}): Message {
	const text = [
		...body,
		...sections.map((section) => section.text),
		...(action ? [`${action.label}: ${action.url}`] : []),
		footerLink ? `${footer} ${footerLink.label}: ${footerLink.url}` : footer,
		`— ${PRODUCT}`,
	].join("\n\n");
	const paragraphs = [
		...body.map((line) => `<p style="margin:0 0 16px">${escapeHtml(line)}</p>`),
		...sections.map((section) => section.html),
	].join("");
	const footerHtml = footerLink
		? `${escapeHtml(footer)} <a href="${escapeHtml(footerLink.url)}" style="color:#525252">${escapeHtml(footerLink.label)}</a>.`
		: escapeHtml(footer);
	const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f5f5f5;color:#171717;font:15px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<div style="max-width:480px;margin:0 auto;padding:32px;background:#ffffff;border:1px solid #e5e5e5;border-radius:8px">
<p style="margin:0 0 24px;font-size:13px;font-weight:600;color:#525252">${PRODUCT}</p>
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">${escapeHtml(heading)}</h1>
${paragraphs}
${
	action
		? `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:10px 16px;background:#171717;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">${escapeHtml(action.label)}</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#525252">Or paste this link into your browser:<br><span style="word-break:break-all">${escapeHtml(action.url)}</span></p>`
		: ""
}
<p style="margin:24px 0 0;font-size:13px;color:#737373">${footerHtml}</p>
</div>
</body>
</html>`;
	return { subject: oneLine(subject), text, html };
}

function oneLine(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

/** The value on one line, cut to `max` characters with an ellipsis. */
export function clip(value: string, max: number): string {
	const line = oneLine(value);
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}
