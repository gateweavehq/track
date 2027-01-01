import { env } from "cloudflare:workers";
import { cleanText } from "@gateweave/track-protocol";
import { eq } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import * as v from "valibot";
import { legalEntries } from "#/lib/legal";
import { rejectArrays } from "#/lib/server-input";
import turnstileTestKeys from "#/lib/turnstile-test-keys.json";
import { emailPattern } from "#/server/email/address";
import { legalLinks } from "#/server/legal";
import { db } from "./auth";
import { readText } from "./body";
import { schema } from "./db";
import { demoEnabled } from "./demo/mode";
import { requestSentText } from "./intake-form-sent";
import { noteRobotCheck } from "./jobs";
import { limitRequests, mayFileRequest } from "./rate-limit";
import { findWorkspaceStub } from "./workspaces";

const FORM_ROUTE = /^\/request\/([\w-]{1,64})\/([0-9a-f]{32})$/;

/** A form's fields are short; this leaves room for a long description and nothing more. */
const MAX_FORM_BODY = 128 * 1024;

const TURNSTILE_VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** The person waits on the form while Turnstile is asked, so not for long. */
const TURNSTILE_TIMEOUT_MS = 10_000;

/** Turnstile's error codes that mean the deployment's secret is wrong, not the person's token. */
const SECRET_ERRORS = new Set(["missing-input-secret", "invalid-input-secret"]);

/** Codes that mean Turnstile did not judge the token. */
const UNJUDGED_ERRORS = new Set(["bad-request", "internal-error"]);

/** What a person types into the form. */
export const submission = rejectArrays(
	v.object({
		title: v.pipe(
			v.string(),
			v.trim(),
			v.minCodePoints(1, "Give the request a title."),
			v.maxCodePoints(512, "Shorten the title."),
		),
		description: v.pipe(v.string(), v.maxCodePoints(20_000, "Shorten the description.")),
		email: v.pipe(
			v.string(),
			v.check((value) => value === "" || emailPattern.test(value), "Check the email address."),
			v.maxCodePoints(254, "Check the email address."),
		),
	}),
);

export function isIntakeFormRequest(url: URL): boolean {
	return url.pathname.startsWith("/request/");
}

const TEST_KEYS = new Set<string>(
	Object.values(turnstileTestKeys).flatMap(({ siteKey, secretKey }) => [siteKey, secretKey]),
);

/**
 * Whether the deployment may use Cloudflare's published test keys. Only a mode that is
 * explicitly local or staging may: the mode is unset in a mistaken or partial deploy, and
 * whatever it holds then is not a reason to weaken the check, so anything but the two explicit
 * values — including an unset or unknown one — is production.
 */
function turnstileTestMode(values: { GATEWEAVE_ENVIRONMENT?: string }): boolean {
	return Boolean(
		import.meta.env.DEV ||
			values.GATEWEAVE_ENVIRONMENT === "local" ||
			values.GATEWEAVE_ENVIRONMENT === "staging",
	);
}

/**
 * Throws before a production-mode deployment answers on a published test key. Cloudflare
 * secrets are write-only, so a deploy cannot inspect an existing value; this runtime refusal is
 * the check that remains, and the deployment's smoke test sees the Worker fail rather than
 * serve bots a pass. A deployment whose mode is unset or unknown is production here, so a
 * missing variable cannot slip a test key through.
 */
export function refuseProductionTurnstileTestKeys(env: {
	GATEWEAVE_ENVIRONMENT?: string;
	TURNSTILE_SITE_KEY?: string;
	TURNSTILE_SECRET_KEY?: string;
}): void {
	if (turnstileTestMode(env)) return;
	const testSiteKey = env.TURNSTILE_SITE_KEY && TEST_KEYS.has(env.TURNSTILE_SITE_KEY);
	const testSecretKey = env.TURNSTILE_SECRET_KEY && TEST_KEYS.has(env.TURNSTILE_SECRET_KEY);
	if (testSiteKey || testSecretKey) {
		throw new Error("Turnstile test keys cannot run in production");
	}
}

/** Whether forms take requests here: Turnstile is set up, and this is not the public demo. */
export function intakeFormsEnabled(): boolean {
	return Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY) && !demoEnabled();
}

/**
 * A team's public request form, which anyone with its link can fill in:
 *
 *   GET  /request/:workspaceId/:formKey  the form
 *   POST /request/:workspaceId/:formKey  files the request into the team's intake
 *
 * There is no session. The form's key, which an admin can replace, admits the person, Turnstile
 * keeps bots out, and each client network can file only so many requests. The workspace must
 * exist in D1 before its Durable Object is reached, so made-up ids never create one.
 */
export async function handleIntakeFormRequest(request: Request): Promise<Response> {
	const url = new URL(request.url);
	const match = FORM_ROUTE.exec(url.pathname);
	const siteKey = env.TURNSTILE_SITE_KEY;
	const secret = env.TURNSTILE_SECRET_KEY;
	if (!match || !siteKey || !secret || demoEnabled()) return notFound();
	const [, workspaceId = "", formKey = ""] = match;

	const workspace = await db
		.select({ id: schema.organization.id, name: schema.organization.name })
		.from(schema.organization)
		.where(eq(schema.organization.id, workspaceId))
		.get();
	const stub = workspace && (await findWorkspaceStub(db, workspace.id));
	const form = stub && (await stub.intakeForm(formKey));
	if (!workspace || !stub || !form) return notFound();
	const where = { workspace: workspace.name, team: form.teamName, siteKey };

	if (request.method === "GET" || request.method === "HEAD") return formPage(200, where);
	if (request.method !== "POST") return message(405, "Method not allowed", "");

	const body = await readText(request, MAX_FORM_BODY);
	if (body === null) return formPage(413, where, {}, "The request is too long.");
	const fields = new URLSearchParams(body);
	// Pasted text may carry NUL characters, which Track refuses. They are invisible, so they are
	// taken out rather than shown as a problem nobody could find (TRK-79).
	const field = (name: string) => cleanText(fields.get(name) ?? "");
	const values = {
		title: field("title"),
		description: field("description"),
		email: field("email").trim(),
	};
	const parsed = v.safeParse(submission, values);
	if (!parsed.success) {
		return formPage(400, where, values, parsed.issues[0]?.message ?? "Check the form.");
	}

	// Cloudflare sets this to the address it saw; clients cannot choose it.
	const address = request.headers.get("cf-connecting-ip") ?? "unknown";
	const tooMany = () =>
		formPage(429, where, values, "You have sent a lot of requests. Try again later.");
	if (!(await mayFileRequest(address))) return tooMany();
	const token = fields.get("cf-turnstile-response") ?? "";
	const check = await verifyTurnstile(secret, token, address, url.hostname);
	if (check === "misconfigured") await noteRobotCheck(db, false);
	// Any answer about the token itself, a refusal too, shows that the secret works.
	if (check === "passed" || (check === "refused" && isAskable(token))) {
		await noteRobotCheck(db, true);
	}
	// A request the check could not judge does not use up any of the address's requests.
	if (check === "unavailable" || check === "misconfigured") {
		return formPage(
			503,
			where,
			values,
			"Your request cannot be sent now: the check that you are a person is unavailable. Try again in some minutes.",
		);
	}
	if (!(await limitRequests(address)).allowed) return tooMany();
	if (check === "refused") {
		return formPage(403, where, values, "We could not tell you are a person. Try again.");
	}

	const { title, description, email } = parsed.output;
	const filed = await stub.fileRequest({
		via: "form",
		key: formKey,
		title,
		description: describe(description, email),
		requester: email ? { workspaceId: workspace.id, email } : null,
		sortOrder: generateKeyBetween(await stub.lastSortOrder(), null),
	});
	if (!filed) return notFound();
	return message(
		201,
		"Request sent",
		escapeHtml(requestSentText(form.teamName, workspace.name, Boolean(email))),
	);
}

/** The request's description, which says who sent it when they left an address. */
export function describe(description: string, email: string): string | null {
	const text = description.trim();
	if (!email) return text || null;
	const from = `Sent through the request form by <${email}>.`;
	return text ? `${text}\n\n${from}` : from;
}

/**
 * What Turnstile says of a token. Only "passed" files anything: "unavailable" and
 * "misconfigured" (the secret is wrong) say nothing about the person.
 */
export type RobotCheck = "passed" | "refused" | "unavailable" | "misconfigured";

/** Whether a token is worth asking Turnstile about; any other is refused here. */
function isAskable(token: string): boolean {
	return token !== "" && token.length <= 2048;
}

/**
 * Asks Turnstile whether a token is a passed challenge, solved on this host: a token from a page
 * elsewhere that uses the same widget does not count. Each token works once.
 */
export async function verifyTurnstile(
	secret: string,
	token: string,
	address: string,
	hostname: string,
	fetcher: typeof fetch = fetch,
): Promise<RobotCheck> {
	if (!isAskable(token)) return "refused";
	try {
		const response = await fetcher(TURNSTILE_VERIFY, {
			method: "POST",
			body: new URLSearchParams({ secret, response: token, remoteip: address }),
			signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
		});
		// An answer that cannot be read is judged by the checks below.
		const outcome = (await response.json().catch(() => null)) as {
			success?: unknown;
			hostname?: unknown;
			"error-codes"?: unknown;
		} | null;
		const errors = Array.isArray(outcome?.["error-codes"]) ? outcome["error-codes"] : [];
		const wrongSecret = errors.some((code) => SECRET_ERRORS.has(code));
		if (
			wrongSecret ||
			!response.ok ||
			typeof outcome?.success !== "boolean" ||
			errors.some((code) => UNJUDGED_ERRORS.has(code))
		) {
			console.error("intake form: Turnstile did not check a token", {
				status: response.status,
				errors,
			});
			return wrongSecret ? "misconfigured" : "unavailable";
		}
		// Cloudflare's always-pass test token names example.com, whatever page served it. Real
		// widgets keep their host checked. Only an explicit test environment skips that check for
		// the exact published test secret; a production copy with the same secret keeps rejecting it.
		const alwaysPassTestKey =
			turnstileTestMode(env) && secret === turnstileTestKeys.alwaysPass.secretKey;
		return outcome.success && (alwaysPassTestKey || outcome.hostname === hostname)
			? "passed"
			: "refused";
	} catch (error) {
		console.error("intake form: Turnstile could not be reached", error);
		return "unavailable";
	}
}

interface FormValues {
	title?: string;
	description?: string;
	email?: string;
}

function formPage(
	status: number,
	where: { workspace: string; team: string; siteKey: string },
	values: FormValues = {},
	problem?: string,
): Response {
	const field =
		"display:block;width:100%;box-sizing:border-box;margin:6px 0 16px;padding:8px 10px;border:1px solid #d4d4d4;border-radius:6px;font:inherit;color:inherit;background:#ffffff";
	const label = "display:block;font-weight:600;font-size:14px";
	const alert = problem
		? `<p role="alert" style="margin:0 0 16px;padding:8px 12px;border-radius:6px;background:#fef2f2;color:#b91c1c">${escapeHtml(problem)}</p>`
		: "";
	const content = `
<p style="margin:0 0 24px;color:#525252">Your request goes to ${escapeHtml(where.team)} at ${escapeHtml(where.workspace)}, who decide whether to take it on.</p>
${alert}
<form method="post">
<label style="${label}" for="title">Title</label>
<input style="${field}" id="title" name="title" required maxlength="512" value="${escapeHtml(values.title ?? "")}">
<label style="${label}" for="description">Description <span style="font-weight:400;color:#737373">(optional)</span></label>
<textarea style="${field};min-height:140px;resize:vertical" id="description" name="description" maxlength="20000">${escapeHtml(values.description ?? "")}</textarea>
<label style="${label}" for="email">Your email <span style="font-weight:400;color:#737373">(optional, for questions about it)</span></label>
<input style="${field}" id="email" name="email" type="email" maxlength="254" autocomplete="email" value="${escapeHtml(values.email ?? "")}">
<div class="cf-turnstile" data-sitekey="${escapeHtml(where.siteKey)}" style="margin:0 0 16px"></div>
<button type="submit" style="padding:10px 16px;background:#171717;color:#ffffff;border:0;border-radius:6px;font:inherit;font-weight:600;cursor:pointer">Send request</button>
</form>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`;
	return html(status, `Request for ${where.team}`, content);
}

function message(status: number, heading: string, text: string): Response {
	return html(status, heading, `<p style="margin:0">${text}</p>`);
}

function notFound(): Response {
	return message(404, "This form is not open", "The link may be old, or the team turned it off.");
}

/** A page of its own: whoever fills in the form is not signed in, and the app is not needed. */
/** Someone leaving their words and address here should be able to read what becomes of them. */
function legalFooter(): string {
	const links = legalEntries(legalLinks()).map(
		({ label, href }) =>
			`<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer" style="color:inherit">${label}</a>`,
	);
	if (links.length === 0) return "";
	return `<footer style="max-width:560px;margin:16px auto 0;text-align:center;font-size:13px;color:#525252">${links.join(" · ")}</footer>`;
}

function html(status: number, heading: string, content: string): Response {
	const page = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>${escapeHtml(heading)} · Gateweave Track</title></head>
<body style="margin:0;padding:24px;background:#f5f5f5;color:#171717;font:15px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<main style="max-width:560px;margin:48px auto;padding:32px;background:#ffffff;border:1px solid #e5e5e5;border-radius:8px">
<h1 style="margin:0 0 8px;font-size:20px;line-height:1.3">${escapeHtml(heading)}</h1>
${content}
</main>
${legalFooter()}
</body>
</html>`;
	return new Response(page, {
		status,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
			// The form uses none of these features, so a script that got in cannot ask for them.
			"Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
			// Turnstile's script and frame are all the page loads from elsewhere.
			"Content-Security-Policy":
				"default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}
