import * as v from "valibot";
import { emailPattern } from "#/server/email/address";

/** One message to one person. Both bodies are sent: some mail clients show only text. */
export interface Email {
	to: string;
	subject: string;
	text: string;
	html: string;
	/** Extra headers, such as `List-Unsubscribe`. Email Service allows only some. */
	headers?: Record<string, string>;
	/** Where a reply goes, in place of the sender. */
	replyTo?: string;
	/**
	 * Tells the person about their own account or workspace, which only they or their workspace
	 * start: it neither needs nor spends the allowance per address that mails others can ask for
	 * (a reset, a confirmation, an invitation) share.
	 */
	own?: true;
	/**
	 * Counted apart from the other mails to this address, so that asking for a new password never
	 * uses up what confirmations and invitations share, nor the other way round.
	 */
	allowance?: "password-reset";
}

/**
 * `own` for an address the person has confirmed. An unconfirmed one may be a stranger's, so its
 * mails stay under the allowance per address.
 */
export function ownIf(confirmed: boolean | undefined): { own?: true } {
	return confirmed ? { own: true } : {};
}

export interface Mailer {
	send(email: Email): Promise<"skipped" | void>;
}

/** Answers `skipped` when the address is over its cap, so nothing was sent. */
export interface LimitedMailer extends Mailer {
	send(email: Email): Promise<"skipped" | undefined>;
}

const address = v.pipe(v.string(), v.regex(emailPattern));

/**
 * Reads a sender written as `Name <address>` or as a bare address. Undefined when it is neither,
 * so a typo turns email off instead of failing every send.
 */
export function parseSender(value: string): string | EmailAddress | undefined {
	const named = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(value);
	const email = (named ? named[2] : value)?.trim() ?? "";
	if (!v.safeParse(address, email).success) return undefined;
	const name = named?.[1]?.replace(/^"|"$/g, "").trim();
	return name ? { name, email } : email;
}

/**
 * Sends through a Cloudflare Email Service binding. Email is optional for self-hosters, so
 * without a binding or a sender this returns undefined and Track runs with email off.
 */
export function createMailer(
	binding: SendEmail | undefined,
	from: string | undefined,
	/** Hears whether each email went out. One refused for its address is its owner's, and says nothing. */
	note: (works: boolean) => Promise<void> = async () => {},
): Mailer | undefined {
	if (!binding || !from) return undefined;
	const sender = parseSender(from);
	if (!sender) {
		console.error("email: EMAIL_FROM is not an email address, so email is off");
		return undefined;
	}
	return {
		async send({ to, subject, text, html, headers, replyTo }) {
			try {
				await binding.send({
					from: sender,
					to,
					subject,
					text,
					html,
					...(headers && { headers }),
					...(replyTo && { replyTo }),
				});
			} catch (error) {
				// Many sends run in the background, where nothing else says why. Only the code,
				// since Workers Logs keeps this and a message can hold the address.
				const code = codeOf(error);
				console.error("email: a message was not sent", { code });
				if (!code.startsWith("E_RECIPIENT_")) await note(false);
				throw error;
			}
			await note(true);
		},
	};
}

/** What Email Service says went wrong, such as `E_RECIPIENT_SUPPRESSED`. */
function codeOf(error: unknown): string {
	const code = error instanceof Error && "code" in error ? error.code : undefined;
	return typeof code === "string" ? code : "unknown";
}
