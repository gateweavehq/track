CREATE TABLE `status_key` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`hash` text NOT NULL,
	`start` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `status_key_hash_unique` ON `status_key` (`hash`);--> statement-breakpoint
CREATE INDEX `statusKey_organizationId_idx` ON `status_key` (`organization_id`);