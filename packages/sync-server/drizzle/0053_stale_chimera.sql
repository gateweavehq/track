CREATE TABLE `lane_registrations` (
	`generation` text PRIMARY KEY NOT NULL,
	`lane` text NOT NULL,
	`binding_id` text NOT NULL,
	`agent_member_id` text NOT NULL,
	`registered_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer,
	`revoked_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lane_registrations_active_lane_idx` ON `lane_registrations` (`lane`,`binding_id`) WHERE "lane_registrations"."revoked_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `lane_registrations_active_member_idx` ON `lane_registrations` (`agent_member_id`) WHERE "lane_registrations"."revoked_at" IS NULL;--> statement-breakpoint
ALTER TABLE `issue_approvals` ADD `registration_generation` text;