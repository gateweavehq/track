import type { Team } from "@gateweave/track-protocol";

/** What the intake page and its channels dialog say while a way in is on and nobody follows. */
export const NOBODY_FOLLOWS = "Nobody follows this intake; new requests reach no inbox.";

/**
 * Whether requests can come in through the team's form or email address while nobody follows its
 * intake, so that no one hears of them. A member who leaves stops following.
 */
export function nobodyFollowsIntake(
	team: Pick<Team, "intakeForm" | "intakeEmail" | "intakeFollowers">,
): boolean {
	return (team.intakeForm || team.intakeEmail) && team.intakeFollowers.length === 0;
}
