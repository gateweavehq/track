CREATE TABLE `alarm_failure` (
	`workspace_id` text NOT NULL,
	`step` text NOT NULL,
	`failed_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `step`)
);
--> statement-breakpoint
-- A step of the daily cron with no run yet counts as run now, so that a new install is not "late"
-- until its first run.
INSERT OR IGNORE INTO `job_run` (`name`, `last_run_at`, `ok`) VALUES
	('demo-cleanup', unixepoch() * 1000, 1),
	('erasures', unixepoch() * 1000, 1),
	('connections', unixepoch() * 1000, 1),
	('prune', unixepoch() * 1000, 1),
	('workspace-deletions', unixepoch() * 1000, 1),
	('moves', unixepoch() * 1000, 1);
