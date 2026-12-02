CREATE TABLE `agent_issue_edits` (
	`mutation_id` text PRIMARY KEY NOT NULL,
	`agent_member_id` text NOT NULL,
	`issue_id` text NOT NULL,
	`edit` text NOT NULL,
	FOREIGN KEY (`mutation_id`) REFERENCES `applied_mutations`(`id`) ON UPDATE no action ON DELETE cascade
);
