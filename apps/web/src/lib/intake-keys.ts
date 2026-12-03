/**
 * Asks the server for a team's intake secrets: the keys of its request form link and intake
 * email address, or null for each way in that is off. They never replicate, so this is the one
 * read that hands them out — admins only, never cached, and it can only fail when offline or
 * no longer an admin, in which case the dialog keeps working without the shareable values.
 */
export async function readIntakeKeys(
	workspaceId: string,
	teamId: string,
): Promise<{ formKey: string | null; emailKey: string | null } | null> {
	try {
		const response = await fetch("/api/intake/keys", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ workspace: workspaceId, team: teamId }),
		});
		if (!response.ok) return null;
		return (await response.json()) as { formKey: string | null; emailKey: string | null };
	} catch {
		return null;
	}
}
