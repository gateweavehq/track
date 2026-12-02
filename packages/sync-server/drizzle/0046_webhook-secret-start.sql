ALTER TABLE `webhooks` ADD `secret_start` text;--> statement-breakpoint
UPDATE `webhooks` SET `secret_start` = substr(`secret`, 1, 10) WHERE `secret_start` IS NULL;
