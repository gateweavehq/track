import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import fixtures from "./markdown-render.fixtures.json";
import { MarkdownView } from "./markdown-view";

// The renderer replaced react-markdown 10 with remark-gfm 4 (AGT-391). Each fixture's markup was
// recorded from react-markdown on the day of the change, and the new renderer must give exactly
// the same: the same elements, attributes and line breaks. The texts cover what people write here
// (tables, task lists, mentions, attachments) and the rarer syntax (footnotes, references, HTML,
// unsafe links). Before the switch the same comparison ran on 3,608 recorded descriptions and
// comments of the team's own workspace with no difference; those texts are not kept in the repo.

const members = new Map([["u-1", { name: "Maya Chen" }]]);

describe("renderMarkdown", () => {
	it.each(fixtures.map((fixture, index) => [index, fixture] as const))(
		"gives react-markdown's markup for fixture %i",
		(_index, { source, html }) => {
			expect(renderToStaticMarkup(<MarkdownView source={source} members={members} />)).toBe(html);
		},
	);
});
