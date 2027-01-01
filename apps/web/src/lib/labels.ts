import type { Label } from "@gateweave/track-protocol";
import { normalize } from "./normalize";

/** The colors offered for labels. Mid-tone, so they read on light and dark backgrounds. */
export const LABEL_COLORS = [
	{ value: "#e5484d", name: "Red" },
	{ value: "#f76b15", name: "Orange" },
	{ value: "#ffc53d", name: "Yellow" },
	{ value: "#46a758", name: "Green" },
	{ value: "#12a594", name: "Teal" },
	{ value: "#0090ff", name: "Blue" },
	{ value: "#6e56cf", name: "Purple" },
	{ value: "#d6409f", name: "Pink" },
	{ value: "#8d8d8d", name: "Gray" },
] as const;

/** A color for a new label, the same for the same name, so labels made by agents vary too. */
export function defaultLabelColor(name: string): string {
	let hash = 0;
	for (const char of name.trim().toLowerCase()) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) | 0;
	return (LABEL_COLORS[Math.abs(hash) % LABEL_COLORS.length] ?? LABEL_COLORS[0]).value;
}

/** A label's name as the server tells names apart: without regard to case. */
const exactName = (name: string) => name.trim().normalize("NFC").toLowerCase();

/**
 * The same without the accents of Latin letters. In other scripts a mark makes another letter:
 * ป่า is not ปา, バス is not ハス and й is not и, so those keep theirs.
 */
const plainName = (name: string) =>
	name
		.trim()
		.normalize("NFKD")
		.replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, "$1")
		.split(/(\p{Script=Latin}+)/u)
		.map((part, index) => (index % 2 ? normalize(part) : part.toLowerCase()))
		.join("")
		.normalize("NFC");

/**
 * The label with this name: first the one written the same but for its case, then one that differs
 * only by the accents of Latin letters, so "cicek" finds the existing "Çiçek" instead of offering a
 * second one, and "Resume" is never taken for "Résumé" where both exist.
 */
export function findLabelByName<L extends Pick<Label, "name">>(
	labels: Iterable<L>,
	name: string,
): L | undefined {
	const exact = exactName(name);
	const plain = plainName(name);
	let close: L | undefined;
	for (const label of labels) {
		if (exactName(label.name) === exact) return label;
		if (!close && plainName(label.name) === plain) close = label;
	}
	return close;
}

export function compareLabels(a: Pick<Label, "name">, b: Pick<Label, "name">): number {
	return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}
