/** Letters removing accents leaves alone, folded: "Işık" as "isik", "Straße" as "strasse", "Łódź" as "lodz". */
const FOLDS: Record<string, string> = {
	ı: "i",
	đ: "d",
	ß: "ss",
	ø: "o",
	ł: "l",
};

/** Lowercase, without diacritics: "Résumé" and "İstanbul" become "resume" and "istanbul". */
export function normalize(text: string): string {
	return text
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[ıđßøł]/g, (letter) => FOLDS[letter] ?? letter);
}
