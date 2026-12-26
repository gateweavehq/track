import { plain } from "@gateweave/track-protocol/valibot";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import * as v from "valibot";
import { isPushEndpoint } from "./push-services";
import { serverInput } from "./server-input";

// A browser's push subscription, saved for the signed-in person. Server code is imported inside
// the handlers, so that it stays out of the browser's bundle.

const endpoint = v.pipe(
	v.string(),
	v.maxCodePoints(1024),
	v.check(isPushEndpoint, "This server sends push only to browsers' push services"),
);

export const subscriptionInput = plain(
	v.object({
		endpoint,
		// A P-256 public key, uncompressed, and a 16-byte secret, in base64url.
		keys: plain(
			v.object({
				p256dh: v.pipe(v.string(), v.regex(/^[\w-]{87}$/)),
				auth: v.pipe(v.string(), v.regex(/^[\w-]{22}$/)),
			}),
		),
	}),
);

export const removeSubscriptionInput = plain(
	v.object({ endpoint: v.pipe(v.string(), v.maxCodePoints(1024)) }),
);

/** The key browsers subscribe with, or null where this server sends no push. */
export const getPushKey = createServerFn({ method: "GET" }).handler(async () => {
	const { pushPublicKey } = await import("#/server/push");
	return pushPublicKey();
});

/** Saves this browser's subscription, tied to this session. False without one, or push off. */
export const savePushSubscription = createServerFn({ method: "POST" })
	.validator(serverInput(subscriptionInput))
	.handler(async ({ data }) => {
		const { savePushDevice } = await import("#/server/push");
		return savePushDevice(getRequest(), {
			endpoint: data.endpoint,
			p256dh: data.keys.p256dh,
			auth: data.keys.auth,
		});
	});

export const removePushSubscription = createServerFn({ method: "POST" })
	.validator(serverInput(removeSubscriptionInput))
	.handler(async ({ data }) => {
		const { removePushDevice } = await import("#/server/push");
		await removePushDevice(getRequest(), data.endpoint);
	});
