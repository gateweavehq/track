/** A team key suggestion from its name: "Platform Engineering" becomes "PE", "Design" "DES". */
export function suggestKey(name: string): string {
	// Spell accented letters without their marks, "Ü" as "U", since a key is plain ASCII.
	const plain = name.normalize("NFD").replace(/\p{M}/gu, "");
	const words = plain.toUpperCase().match(/[A-Z0-9]+/g) ?? [];
	const key =
		words.length > 1 ? words.map((word) => word[0]).join("") : (words[0] ?? "").slice(0, 3);
	return key.replace(/^[0-9]+/, "").slice(0, 7);
}
