ALTER TABLE `requesters` ADD `reply_key_hash` text;--> statement-breakpoint
CREATE INDEX `requesters_reply_key_hash_idx` ON `requesters` (`reply_key_hash`);