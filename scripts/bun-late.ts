import { afterEach } from "bun:test";

// Under Bun all files share one process, and the page of a file is taken away as the file ends. A
// dialog or menu that a test closes hands the focus back a moment later, which then found no page and
// failed between two tests. So each test with a page ends after that moment. Vitest needs none of it.
const later = setTimeout;
afterEach(async () => {
	if (typeof document !== "undefined") await new Promise((resolve) => later(resolve, 0));
});
