/**
 * Comment text that has not been sent, kept in this tab, so it is still there after the page had to
 * be loaded again, as after a release. Kept under the person who typed it, and dropped at sign-out.
 */
import { CHANGE_FAILED_MESSAGE } from "@gateweave/track-protocol";
import { MutationError } from "@gateweave/track-sync-client";

const PREFIX = "track:draft:";

const keyOf = (userId: string, name: string) => `${PREFIX}${userId}:${name}`;

/** Every use of storage can throw (blocked, full, absent): text is then held by the page alone. */
function inStorage<T>(read: (storage: Storage) => T): T | undefined {
	try {
		return read(window.sessionStorage);
	} catch {
		return undefined;
	}
}

export function readDraft(userId: string, name: string): string | undefined {
	return inStorage((storage) => storage.getItem(keyOf(userId, name)) ?? undefined);
}

/** Empty text is no draft. */
export function writeDraft(userId: string, name: string, text: string): void {
	inStorage((storage) => {
		if (text) storage.setItem(keyOf(userId, name), text);
		else storage.removeItem(keyOf(userId, name));
	});
}

/** The names of this person's drafts that start with `start`. */
export function draftNames(userId: string, start: string): string[] {
	const prefix = keyOf(userId, "");
	return (
		inStorage((storage) =>
			Object.keys(storage)
				.filter((key) => key.startsWith(prefix + start))
				.map((key) => key.slice(prefix.length)),
		) ?? []
	);
}

export function forgetDrafts(): void {
	inStorage((storage) => {
		for (const key of Object.keys(storage)) {
			if (key.startsWith(PREFIX)) storage.removeItem(key);
		}
	});
}

let restored = 0;
const listeners = new Set<() => void>();

/** Puts text that could not be sent back, after whatever is already typed there. */
export function restoreDraft(userId: string, name: string, text: string): void {
	const typed = readDraft(userId, name);
	writeDraft(userId, name, typed ? `${typed}\n\n${text}` : text);
	restored++;
	for (const listener of listeners) listener();
}

/** Changes when text was put back, for a box on screen to read it again. */
export const restoredDrafts = {
	subscribe(listener: () => void): () => void {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	},
	count: () => restored,
};

/**
 * A comment typed before a release that this build cannot send, or one the server failed to save
 * every time: its text goes back in the comment box, and the refusal says so. Every other refusal
 * comes back as it was.
 */
export function keepRefusedComment(userId: string, error: MutationError): MutationError {
	const { name, args } = error.mutation;
	const { issueId, body } = args as { issueId?: unknown; body?: unknown };
	const ours = error.storedUnreadable || error.message === CHANGE_FAILED_MESSAGE;
	if (!ours || name !== "comment.create") return error;
	if (typeof issueId !== "string" || typeof body !== "string" || !body) return error;
	restoreDraft(userId, `new:${issueId}`, body);
	return new MutationError(
		error.reason,
		"Your comment was not sent. Its text is in the comment box of the issue, ready to send",
		error.mutation,
		true,
	);
}
