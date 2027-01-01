import * as v from "valibot";

/**
 * Reads for Gateweave Backup (docs/architecture.md, "Backups"). A backup dumps a workspace's SQLite
 * by sending the SELECTs of its dump, and they run here together, in one transaction that is
 * always rolled back: they see one moment, and nothing they run can change the workspace. Only
 * reads get in, one statement each, as a second guard.
 */
const READ = /^\s*(?:SELECT\b|PRAGMA\s+table_(?:list|info|xinfo)\b)/i;

/**
 * The kind of value a refusal names, in the words the backup's catalog has always shown. Never
 * the value itself, since it was sent from outside.
 */
function kind(input: unknown): string {
	if (input === null) return "null";
	return Array.isArray(input) ? "array" : typeof input;
}

// A refusal's text lands in the backup's catalog, so each keeps the wording Zod gave it.
export const backupStatements = v.pipe(
	v.array(
		v.pipe(
			v.string((issue) => `Invalid input: expected string, received ${kind(issue.input)}`),
			v.check(
				(sql) => [...sql].length <= 100_000,
				"Too big: expected string to have <=100000 characters",
			),
			v.regex(READ, "A backup only reads: SELECT, or PRAGMA table_list or table_info."),
			v.check((sql) => !sql.includes(";"), "One statement at a time."),
		),
		(issue) => `Invalid input: expected array, received ${kind(issue.input)}`,
	),
	v.minLength(1, "Too small: expected array to have >=1 items"),
	v.maxLength(1000, "Too big: expected array to have <=1000 items"),
);

export type BackupRow = Record<string, SqlStorageValue>;

class RollBack extends Error {}

/** Runs the statements together and rolls back whatever they did, returning each one's rows. */
export function readRolledBack(storage: DurableObjectStorage, statements: string[]): BackupRow[][] {
	let rows: BackupRow[][] = [];
	try {
		storage.transactionSync(() => {
			rows = statements.map((sql) => storage.sql.exec<BackupRow>(sql).toArray());
			throw new RollBack();
		});
	} catch (error) {
		if (!(error instanceof RollBack)) throw error;
	}
	return rows;
}

/**
 * Reads for a backup: statements from outside, checked first. A refusal says why, never what was
 * sent, since its message lands in the backup's catalog.
 */
export function readForBackup(storage: DurableObjectStorage, statements: unknown): BackupRow[][] {
	const parsed = v.safeParse(backupStatements, statements);
	if (!parsed.success) {
		const reason = parsed.issues[0]?.message ?? "Not a list of statements.";
		throw new Error(`The workspace refused the backup's read. ${reason}`);
	}
	return readRolledBack(storage, parsed.output);
}
