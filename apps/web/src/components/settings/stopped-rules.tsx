import { useRules } from "#/lib/queries";
import { type RuleUse, stoppedRulesNote } from "#/lib/rules";

/** A sentence for a delete dialog, when rules would stop with what is deleted. */
export function StoppedRules({ use }: { use: RuleUse }) {
	const note = stoppedRulesNote(useRules(), use);
	return note ? ` ${note}` : null;
}
