import { createServerFn } from "@tanstack/react-start";

/**
 * This deployment's legal pages, for a page that has not loaded them: an error or a missing page,
 * which points there to reach whoever runs the server. Undefined where none is set.
 */
export const getLegalLinks = createServerFn({ method: "GET" }).handler(async () => {
	const { legalLinks } = await import("#/server/legal");
	return legalLinks() ?? null;
});
