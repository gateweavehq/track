CREATE TABLE `feedback_grants` (
	`generation` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`team_id` text NOT NULL,
	`title` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_grants_source_active_idx` ON `feedback_grants` (`source_id`) WHERE "feedback_grants"."revoked_at" IS NULL;--> statement-breakpoint
CREATE TABLE `feedback_receipts` (
	`generation` text NOT NULL,
	`delivery_id` text NOT NULL,
	`projection_hash` text NOT NULL,
	`issue_id` text NOT NULL,
	`first_at` integer NOT NULL,
	`last_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_receipts_delivery_idx` ON `feedback_receipts` (`generation`,`delivery_id`);--> statement-breakpoint
CREATE INDEX `feedback_receipts_expiry_idx` ON `feedback_receipts` (`expires_at`);