import { normalize } from "./normalize";

/**
 * A cmdk filter over an item's label and keywords only, never its value: the value is an internal
 * id, and cmdk's own scorer matches its random letters, so typing "bo" listed people whose names
 * hold no such letters. Both sides are normalized, so "cicek" finds "Çiçek". A word starting a
 * label or keyword ranks before one inside it.
 */
export function labelKeywordsFilter(value: string, search: string, keywords?: string[]): number {
	const needle = normalize(search.trim());
	if (!needle) return 1;
	let inside = 0;
	for (const keyword of keywords ?? []) {
		const haystack = normalize(keyword);
		if (haystack.split(/\s+/).some((word) => word.startsWith(needle))) return 1;
		if (haystack.includes(needle)) inside = 0.5;
	}
	return inside;
}
