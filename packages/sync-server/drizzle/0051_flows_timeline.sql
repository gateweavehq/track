CREATE TABLE `flows_release_links` (
	`issue_id` text PRIMARY KEY NOT NULL,
	`release_key` text NOT NULL,
	`agents_source_id` text NOT NULL,
	`growth_source_id` text NOT NULL,
	`agents_workspace_id` text NOT NULL,
	`agents_run_id` text NOT NULL,
	`flow_revision` text NOT NULL,
	`signed_source_digest` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `flows_release_links_release_key_unique` ON `flows_release_links` (`release_key`);--> statement-breakpoint
CREATE TABLE `flows_transitions` (
	`release_key` text NOT NULL,
	`transition_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`state` text NOT NULL,
	`provider_ref` text,
	PRIMARY KEY(`release_key`, `transition_id`),
	FOREIGN KEY (`release_key`) REFERENCES `flows_release_links`(`release_key`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `flows_transition_sequence_idx` ON `flows_transitions` (`release_key`,`sequence`);