import { and, eq } from "drizzle-orm";
import type { Database } from "./db";
import { schema } from "./db";

/** Notes that a step of a workspace's alarm keeps failing, or takes the note away. */
export async function noteAlarmStep(
	db: Database,
	workspaceId: string,
	step: string,
	failing: boolean,
): Promise<void> {
	const note = schema.alarmFailure;
	if (!failing) {
		await db
			.delete(note)
			.where(and(eq(note.workspaceId, workspaceId), eq(note.step, step)))
			.run();
		return;
	}
	const failedAt = Date.now();
	await db
		.insert(note)
		.values({ workspaceId, step, failedAt })
		.onConflictDoUpdate({ target: [note.workspaceId, note.step], set: { failedAt } })
		.run();
}
