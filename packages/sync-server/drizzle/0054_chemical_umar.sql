DROP INDEX `lane_registrations_active_lane_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `lane_registrations_active_binding_idx` ON `lane_registrations` (`binding_id`) WHERE "lane_registrations"."revoked_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `lane_registrations_active_lane_idx` ON `lane_registrations` (`lane`) WHERE "lane_registrations"."revoked_at" IS NULL;