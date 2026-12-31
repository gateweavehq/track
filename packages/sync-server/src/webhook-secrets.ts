/** The deployment's keys that seal webhook signing secrets inside each workspace's database. */
export interface SecretsKeySettings {
	SECRETS_KEY?: string | undefined;
	SECRETS_KEY_PREVIOUS?: string | undefined;
}

export interface SecretsKey {
	id: string;
	hkdf: CryptoKey;
}

interface SecretsKeys {
	current: SecretsKey | null;
	previous: SecretsKey | null;
}

export interface WebhookSealer {
	currentId: string;
	seal(plaintext: string): Promise<string>;
	/** Throws when the value is not a seal this deployment's keys open. */
	open(sealed: string): Promise<string>;
}

export class SecretsKeyError extends Error {
	readonly setting: "SECRETS_KEY" | "SECRETS_KEY_PREVIOUS";

	constructor(setting: "SECRETS_KEY" | "SECRETS_KEY_PREVIOUS", message: string) {
		super(message);
		this.setting = setting;
	}
}

export const MIN_SECRET_KEY_BYTES = 32;
const KEY_ID_INFO = new TextEncoder().encode("gateweave-track/webhook-secret-key-id");
const SALT = new TextEncoder().encode("gateweave-track/webhook-secrets/v1");
/**
 * Each key, made once for the isolate. Only a finished key is kept, never its promise: the
 * runtime settles a promise only in the request that made it, so one from a cancelled request would
 * leave every later request waiting. Requests at the same moment each make their own.
 */
const made = new Map<string, SecretsKey>();

export function toBase64(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes));
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

function keyBytes(text: string | undefined, name: string): Uint8Array<ArrayBuffer> | null {
	// Only an absent setting keeps sealing optional: a setting present but empty is as invalid
	// as one that does not decode, so a mistake never passes for a deployment without keys.
	if (text === undefined) return null;
	let bytes: Uint8Array<ArrayBuffer>;
	try {
		bytes = fromBase64(text);
	} catch {
		throw new SecretsKeyError(
			name as "SECRETS_KEY" | "SECRETS_KEY_PREVIOUS",
			`${name} must be base64`,
		);
	}
	if (bytes.length < MIN_SECRET_KEY_BYTES) {
		throw new SecretsKeyError(
			name as "SECRETS_KEY" | "SECRETS_KEY_PREVIOUS",
			`${name} must decode to at least ${MIN_SECRET_KEY_BYTES} bytes`,
		);
	}
	return bytes;
}

async function keyOf(text: string | undefined, name: string): Promise<SecretsKey | null> {
	if (text === undefined) return null;
	const bytes = keyBytes(text, name);
	if (!bytes) return null;
	const kept = made.get(text);
	if (kept) return kept;
	const mac = await crypto.subtle.importKey(
		"raw",
		bytes,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const digest = new Uint8Array(await crypto.subtle.sign("HMAC", mac, KEY_ID_INFO));
	const key = {
		id: toBase64(digest.subarray(0, 8)),
		hkdf: await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]),
	};
	made.set(text, key);
	return key;
}

async function keysOf(settings: SecretsKeySettings): Promise<SecretsKeys> {
	const [current, previous] = await Promise.all([
		keyOf(settings.SECRETS_KEY, "SECRETS_KEY"),
		keyOf(settings.SECRETS_KEY_PREVIOUS, "SECRETS_KEY_PREVIOUS"),
	]);
	return {
		current,
		previous: previous && previous.id !== current?.id ? previous : null,
	};
}

function scopedKey(key: SecretsKey, scope: string): Promise<CryptoKey> {
	return crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: SALT, info: new TextEncoder().encode(scope) },
		key.hkdf,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

function parse(sealed: string) {
	const parts = sealed.split(".");
	if (parts.length !== 4 || parts[0] !== "v1") return null;
	const [, id, iv, data] = parts;
	if (!id || !iv || !data) return null;
	try {
		return { id, iv: fromBase64(iv), data: fromBase64(data) };
	} catch {
		return null;
	}
}

/** Whether a stored secret is sealed rather than the plaintext signing secret. */
export function isSealedSecret(stored: string): boolean {
	return stored.startsWith("v1.");
}

/** The id of the key a sealed secret names, or null for plaintext and unreadable text. */
export function sealedKeyId(stored: string): string | null {
	return parse(stored)?.id ?? null;
}

/** A sealer for one workspace, or null where this deployment has no current key. A configured but invalid key throws. */
export async function webhookSealer(
	settings: SecretsKeySettings,
	scope: string | undefined,
): Promise<WebhookSealer | null> {
	const keys = await keysOf(settings);
	const current = keys.current;
	if (!current) {
		// A previous key on its own is a rotation half done: deliveries under it could open,
		// yet nothing new can seal, and silence would hide the mistake. Refuse it loudly.
		if (settings.SECRETS_KEY_PREVIOUS !== undefined) {
			throw new SecretsKeyError(
				"SECRETS_KEY_PREVIOUS",
				"SECRETS_KEY_PREVIOUS is set while SECRETS_KEY is unset",
			);
		}
		return null;
	}
	if (!scope) throw new Error("Webhook secrets need a named workspace");
	return {
		currentId: current.id,
		async seal(plaintext) {
			const iv = crypto.getRandomValues(new Uint8Array(12));
			const sealed = await crypto.subtle.encrypt(
				{ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(scope) },
				await scopedKey(current, scope),
				new TextEncoder().encode(plaintext),
			);
			return `v1.${current.id}.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
		},
		async open(sealed) {
			const parts = parse(sealed);
			if (!parts) throw new Error("Not a sealed webhook secret");
			for (const key of [keys.current, keys.previous]) {
				if (!key || key.id !== parts.id) continue;
				try {
					const plaintext = await crypto.subtle.decrypt(
						{ name: "AES-GCM", iv: parts.iv, additionalData: new TextEncoder().encode(scope) },
						await scopedKey(key, scope),
						parts.data,
					);
					return new TextDecoder().decode(plaintext);
				} catch {
					// The previous key is tried too; neither error may say anything about the secret.
				}
			}
			throw new Error("A webhook secret could not be opened");
		},
	};
}
