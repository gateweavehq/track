/**
 * What the only owner of workspaces reads when their account cannot go yet. No page deletes a
 * workspace, so where the deployment has a privacy page, that is whom to ask; a deployment
 * without one says what it always said.
 */
export function onlyOwnerMessage(names: string[], privacy: string | undefined): string {
	const workspaces = names.join(", ");
	if (!privacy) {
		return `You are the only owner of ${workspaces}. Make someone else an owner of each, or delete it, first.`;
	}
	return `You are the only owner of ${workspaces}. Make someone else an owner of each first. To have a workspace deleted instead, ask through ${privacy}.`;
}
