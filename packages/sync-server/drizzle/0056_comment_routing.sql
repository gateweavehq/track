ALTER TABLE `comments` ADD `routing` text;--> statement-breakpoint
CREATE INDEX `comments_routed_idx` ON `comments` (`id`) WHERE "comments"."routing" IS NOT NULL;