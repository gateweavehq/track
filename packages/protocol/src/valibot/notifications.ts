import * as v from "valibot";
import { NOTIFICATION_KINDS, NOTIFICATION_LEVELS } from "../notifications";
import { plain } from "./issues";

/**
 * A change to a person's settings, as `notificationSettingsPatch` in `../notifications`. Valibot's
 * `record` with a picklist key already allows kinds to be left out, as Zod's `partialRecord` does.
 */
export const notificationSettingsPatch = plain(
	v.record(v.picklist(NOTIFICATION_KINDS), v.picklist(NOTIFICATION_LEVELS)),
);
