CREATE TABLE `status_boards` (
	`key` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`as_of` integer NOT NULL,
	`sections` text NOT NULL,
	`updated_at` integer NOT NULL
);
