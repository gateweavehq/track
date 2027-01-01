import { expect, it } from "vitest";
import { nobodyFollowsIntake } from "./intake-followers";

it("says so only while a way in is on and nobody follows the intake", () => {
	const team = { intakeForm: false, intakeEmail: false, intakeFollowers: [] };
	expect(nobodyFollowsIntake(team)).toBe(false);
	expect(nobodyFollowsIntake({ ...team, intakeForm: true })).toBe(true);
	expect(nobodyFollowsIntake({ ...team, intakeEmail: true })).toBe(true);
	expect(nobodyFollowsIntake({ ...team, intakeEmail: true, intakeFollowers: ["user-1"] })).toBe(
		false,
	);
});
