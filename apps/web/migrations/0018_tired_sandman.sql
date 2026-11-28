CREATE TABLE `machine_client` (
	`organization_id` text NOT NULL,
	`client_id` text NOT NULL,
	`added_by` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`organization_id`, `client_id`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `machineClient_clientId_idx` ON `machine_client` (`client_id`);