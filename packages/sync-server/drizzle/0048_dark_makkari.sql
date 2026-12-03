ALTER TABLE `teams` ADD `intake_form_key_hash` text;--> statement-breakpoint
ALTER TABLE `teams` ADD `intake_email_key_hash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `teams_intake_form_key_hash_idx` ON `teams` (`intake_form_key_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `teams_intake_email_key_hash_idx` ON `teams` (`intake_email_key_hash`);