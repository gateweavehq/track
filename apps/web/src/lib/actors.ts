import {
	FEEDBACK_ACTOR_ID,
	GITHUB_ACTOR_ID,
	INTAKE_EMAIL_ACTOR_ID,
	INTAKE_FORM_ACTOR_ID,
	type Member,
	type Rule,
	ruleIdOfActor,
	SOURCE_ACTOR_ID,
	SYSTEM_ACTOR_ID,
} from "@gateweave/track-protocol";

/** The name of what acts on its own: Track, GitHub, or a team's request form or email address. */
export function systemActorName(id: string): string | null {
	if (id === SYSTEM_ACTOR_ID) return "Track";
	if (id === SOURCE_ACTOR_ID) return "Connected product";
	if (id === GITHUB_ACTOR_ID) return "GitHub";
	if (id === INTAKE_FORM_ACTOR_ID) return "Request form";
	if (id === INTAKE_EMAIL_ACTOR_ID) return "Email";
	if (id === FEEDBACK_ACTOR_ID) return "Feedback";
	return null;
}

/**
 * Who made a change: a member, or Track, GitHub, or a team's request form or email address acting
 * on its own. A rule acts as `rule:<id>` — pass the workspace's rules for it to read as the
 * rule's name, or a rule that is gone reads as "a rule".
 */
export function actorName(
	id: string,
	members: ReadonlyMap<string, Pick<Member, "name">>,
	rules?: ReadonlyMap<string, Pick<Rule, "name">>,
): string {
	const system = systemActorName(id);
	if (system !== null) return system;
	const ruleId = ruleIdOfActor(id);
	if (ruleId !== null) {
		const name = rules?.get(ruleId)?.name;
		return name ? `Rule ${name}` : "A rule";
	}
	return members.get(id)?.name ?? "Someone";
}
