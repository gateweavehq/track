/** Takes the unread count off the installed app's icon, where the platform shows one. */
export function clearAppBadge(): void {
	if (typeof navigator === "undefined" || !("clearAppBadge" in navigator)) return;
	navigator.clearAppBadge().catch(() => {
		// Not installed, or the platform has no badges.
	});
}
