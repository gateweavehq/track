CREATE TABLE `issue_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`issue_id` text NOT NULL,
	`issue_version` integer NOT NULL,
	`lane` text NOT NULL,
	`binding_id` text NOT NULL,
	`approved_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`revoked_by` text,
	`consumed_at` integer,
	`consumed_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `issue_approvals_active_idx` ON `issue_approvals` (`issue_id`,`lane`,`binding_id`) WHERE "issue_approvals"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX `issue_approvals_issue_idx` ON `issue_approvals` (`issue_id`);