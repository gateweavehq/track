ALTER TABLE `issue_approvals` ADD `receipt_id` text;--> statement-breakpoint
ALTER TABLE `issue_approvals` ADD `receipt_issuer` text;--> statement-breakpoint
ALTER TABLE `issue_approvals` ADD `receipt_audience` text;--> statement-breakpoint
ALTER TABLE `issue_approvals` ADD `receipt_action_hash` text;--> statement-breakpoint
ALTER TABLE `issue_approvals` ADD `receipt_issued_at` integer;--> statement-breakpoint
ALTER TABLE `issue_approvals` ADD `receipt_expires_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `issue_approvals_receipt_idx` ON `issue_approvals` (`receipt_id`);