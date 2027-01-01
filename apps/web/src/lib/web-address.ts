// A name is printed in emails to people who never asked for it, and mail programs turn a web
// address in plain text into a link: `https://…`, `www.…` or a bare `word.tld`.

/**
 * A dot of a web address: the one before an ending of two or more letters, and the one of `www.`. The
 * full stops of Chinese and Japanese count before a Latin ending only, as they also end a sentence.
 */
const ADDRESS_DOT =
	/(?<=[\p{L}\p{M}\p{N}])(?:\.(?=\p{L}[\p{L}\p{M}]|xn--)|[。．｡](?=[a-z]{2}|xn--))|(?<=(?<![\p{L}\p{N}])www)[.。．｡](?=[\p{L}\p{N}])/giu;

/** Whether a mail program could make a link out of some part of this text. */
export function holdsWebAddress(text: string): boolean {
	return text.includes("://") || text.search(ADDRESS_DOT) !== -1;
}

/** The text as a mail program shows it without a link, for names stored before they were checked. */
export function withoutLinks(text: string): string {
	return text.replaceAll("://", "[://]").replace(ADDRESS_DOT, "[.]");
}

export const NAME_HOLDS_ADDRESS =
	"A name cannot contain a web address. A space after the dot helps.";
