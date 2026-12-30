/** Lowercase, without diacritics: "Résumé" and "İstanbul" become "resume" and "istanbul". */
export function normalize(text: string): string {
	return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ı", "i");
}
