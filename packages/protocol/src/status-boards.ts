import * as v from "valibot";

/** Limits of one board, of the boards of a workspace, and of a post's body. */
export const BOARDS_PER_WORKSPACE = 8;
export const SECTIONS_PER_BOARD = 6;
export const ROWS_PER_SECTION = 40;
export const BOARD_TITLE_LENGTH = 120;
export const BOARD_DETAIL_LENGTH = 300;
export const BOARD_BODY_BYTES = 64 * 1024;
/** A board key the posting program chooses: letters, digits, `-` and `_`, 1 to 64 long. */
export const boardKey = /^[A-Za-z0-9_-]{1,64}$/;

export const BOARD_STATES = ["ok", "working", "waiting", "attention"] as const;
export type BoardState = (typeof BOARD_STATES)[number];

// A protocol-relative or scheme-relative spelling is not https either: the scheme must be written
// out, and a host must follow it. The browser parses what passes when the link is pressed.
const httpsHref = v.pipe(
	v.string(),
	v.maxLength(2048),
	v.regex(/^https:\/\/[^\s/?#][^\s]*$/, "A link must be an https address."),
);

/** A moment in milliseconds that a date can hold; a larger number has no day to show. */
const moment = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(8_640_000_000_000_000));

export const boardRow = v.object({
	state: v.picklist(BOARD_STATES),
	title: v.pipe(v.string(), v.minLength(1), v.maxLength(BOARD_TITLE_LENGTH)),
	detail: v.optional(v.pipe(v.string(), v.maxLength(BOARD_DETAIL_LENGTH))),
	href: v.optional(httpsHref),
	since: v.optional(moment),
});
export type BoardRow = v.InferOutput<typeof boardRow>;

export const boardSection = v.object({
	title: v.pipe(v.string(), v.minLength(1), v.maxLength(BOARD_TITLE_LENGTH)),
	rows: v.pipe(v.array(boardRow), v.maxLength(ROWS_PER_SECTION)),
});
export type BoardSection = v.InferOutput<typeof boardSection>;

export const boardPost = v.object({
	lang: v.optional(v.picklist(["en", "tr"])),
	title: v.pipe(v.string(), v.minLength(1), v.maxLength(BOARD_TITLE_LENGTH)),
	asOf: moment,
	sections: v.pipe(v.array(boardSection), v.maxLength(SECTIONS_PER_BOARD)),
});
export type BoardPost = v.InferOutput<typeof boardPost>;

/** What a member reads of one board. */
export interface StatusBoard extends BoardPost {
	key: string;
	updatedAt: number;
}
