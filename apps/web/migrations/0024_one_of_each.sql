-- Custom SQL migration: one of each, however many requests arrive at once.
--
-- The plugins read and then write, so two presses could both find nothing and both write. The
-- database now decides. A server that already holds such twins keeps one of each first.
--
-- Two open invitations to one address: the one that lasts longest stays open, the others are
-- withdrawn and kept.
UPDATE `invitation` SET `status` = 'canceled' WHERE `status` = 'pending' AND `rowid` NOT IN (
	SELECT `keep` FROM (
		SELECT `rowid` AS `keep`, row_number() OVER (
			PARTITION BY `organization_id`, `email` ORDER BY `expires_at` DESC, `rowid` DESC
		) AS `place`
		FROM `invitation` WHERE `status` = 'pending'
	) WHERE `place` = 1
);--> statement-breakpoint
CREATE UNIQUE INDEX `invitation_pending_unique` ON `invitation` (`organization_id`,`email`) WHERE `status` = 'pending';--> statement-breakpoint
-- An invitation past its end still reads `pending`, and the plugin does not withdraw it when the
-- address is invited again. It makes way here, or it would refuse the new one.
CREATE TRIGGER `invitation_expired_makes_way`
BEFORE INSERT ON `invitation`
WHEN new.`status` = 'pending'
BEGIN
	UPDATE `invitation` SET `status` = 'canceled'
	WHERE `organization_id` = new.`organization_id` AND `email` = new.`email` AND `status` = 'pending'
		AND `expires_at` <= cast(unixepoch('subsecond') * 1000 as integer);
END;--> statement-breakpoint
-- One person twice in a workspace: the row with the most rights stays, an owner before an admin
-- before the rest, and of two alike the first written. Nothing refers to a member's id: every table
-- and workspace names a member by user and workspace. The rows that go are noted in
-- `former_member` by its trigger, which only repeats what the row that stays already says.
DELETE FROM `member` WHERE `rowid` NOT IN (
	SELECT `keep` FROM (
		SELECT `rowid` AS `keep`, row_number() OVER (
			PARTITION BY `organization_id`, `user_id`
			ORDER BY instr(',' || `role` || ',', ',owner,') > 0 DESC,
				instr(',' || `role` || ',', ',admin,') > 0 DESC, `rowid`
		) AS `place`
		FROM `member`
	) WHERE `place` = 1
);--> statement-breakpoint
CREATE UNIQUE INDEX `member_organization_user_unique` ON `member` (`organization_id`,`user_id`);
