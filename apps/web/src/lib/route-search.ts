import { plain } from "@gateweave/track-protocol/valibot";
import * as v from "valibot";
import { lenient } from "./server-input";

// The search parameters each public page reads. A value that is missing or not what the page
// expects is dropped rather than refused, so an old or hand-edited link still opens the page.
// `plain` refuses an array, as Zod did; the router never passes one, but the parity test holds us to it.

// The page another server sends an admin to, to add an agent member and its webhook in one step
// ("Connecting an agent in one step" in docs/architecture.md). Its query is read raw, by the server:
// the router would turn a value that looks like a number into one, and `state` must come back as
// it was sent.
export const connectAgentSearch = plain(v.looseObject({}));

export const oauthWorkspaceSearch = plain(v.looseObject({}));

export const membersSearch = plain(v.object({ invite: lenient(v.boolean()) }));

export const forgotPasswordSearch = plain(v.object({ email: lenient(v.string()) }));

// A confirmation link that failed, sent back to the home page with an error code.
export const homeSearch = plain(v.object({ error: lenient(v.string()) }));

// A verification link that failed sends the browser back here with an error code.
export const invitationSearch = plain(v.object({ error: lenient(v.string()) }));

export const inviteSearch = plain(
	v.object({
		error: lenient(v.string()),
		flow: lenient(v.pipe(v.string(), v.maxCodePoints(128))),
	}),
);

// Better Auth sends people here with the signed authorization request in the query. Loose, so
// every signed OAuth parameter stays available; unsigned analytics parameters are filtered later.
export const consentSearch = plain(
	v.looseObject({
		client_id: v.fallback(v.string(), ""),
		redirect_uri: lenient(v.string()),
	}),
);

// Old emailed links went through Better Auth with the token in the query; new ones carry it after
// the #, which a browser sends to nobody. The error is from a link Better Auth already checked.
export const resetSearch = plain(
	v.object({
		token: lenient(v.string()),
		error: lenient(v.string()),
	}),
);

// Loose, so the parameters of an agent's authorization request stay in the URL. The OAuth client
// plugin reads them from there when signing in.
export const loginSearch = plain(
	v.looseObject({
		/** Where to go once signed in, such as the invitation that sent the user here. */
		redirect: lenient(v.string()),
		/** Prefills the email field, for example with the address an invitation was sent to. */
		email: lenient(v.string()),
		mode: lenient(v.picklist(["sign-in", "sign-up"])),
		/** Why a sign-in through GitHub or another provider came back here. */
		error: lenient(v.string()),
	}),
);
