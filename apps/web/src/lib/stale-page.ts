/**
 * A page opened before a release asks for files the new build no longer has. Only loading the page
 * again helps.
 */
const MISSING_FILE =
	/dynamically imported module|importing a module script failed|unable to preload css/i;

export function isMissingFile(error: unknown): boolean {
	return error instanceof Error && MISSING_FILE.test(error.message);
}

/**
 * Loads the page again, once for the build it runs, so it can never loop. `build` is this file's
 * address, which differs from build to build. Without storage to remember it, or offline, not at all.
 */
export function reloadOnce(build: string = import.meta.url): void {
	if (navigator.onLine === false) return;
	try {
		const key = `track:reloaded:${build}`;
		if (sessionStorage.getItem(key)) return;
		sessionStorage.setItem(key, "1");
	} catch {
		return;
	}
	window.location.reload();
}
