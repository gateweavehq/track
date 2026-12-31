ALTER TABLE `comments` ADD `via` text;--> statement-breakpoint
ALTER TABLE `comments` ADD `closed_at` integer;--> statement-breakpoint
ALTER TABLE `oplog` ADD `quiet` integer;