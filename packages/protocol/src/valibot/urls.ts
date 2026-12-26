// The runtime's own URL parser, typed here because the protocol's tsconfig knows no DOM.
declare const URL: {
	new (input: string): { href: string; protocol: string };
};

/** The length of `text` in code points, as Zod's `max` counts it. */
export function codePoints(text: string): number {
	let count = 0;
	for (const _ of text) count++;
	return count;
}

/**
 * The URL in `input` as Zod's `url({ protocol: /^https?$/ })` reads it: trimmed, parsed by the
 * runtime, with an http or https scheme. Undefined when Zod would refuse it.
 */
export function httpUrl(input: string): { href: string; trimmed: string } | undefined {
	const trimmed = input.trim();
	try {
		const url = new URL(trimmed);
		const scheme = url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol;
		return /^https?$/.test(scheme) ? { href: url.href, trimmed } : undefined;
	} catch {
		return undefined;
	}
}
