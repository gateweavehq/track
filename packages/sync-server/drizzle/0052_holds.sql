CREATE TABLE `hold_state` (
	`id` text PRIMARY KEY NOT NULL,
	`initialized_by` text NOT NULL,
	`initialized_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `holds` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`kind` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`cleared_at` integer,
	`cleared_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `holds_active_label_idx` ON `holds` (`label`) WHERE "holds"."cleared_at" IS NULL;