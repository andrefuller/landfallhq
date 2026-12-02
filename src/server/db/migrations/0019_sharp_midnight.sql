CREATE TABLE `calendar_removal` (
	`event_id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `interview` ADD `uid` text;--> statement-breakpoint
ALTER TABLE `interview` ADD `calendar_event_id` text;--> statement-breakpoint
ALTER TABLE `interview` ADD `calendar_owned` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `interview` ADD `calendar_dirty` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `interview` ADD `calendar_synced_at` integer;--> statement-breakpoint
ALTER TABLE `interview` ADD `updated_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `interview` SET `uid` = lower(hex(randomblob(16))) WHERE `uid` IS NULL;--> statement-breakpoint
UPDATE `interview` SET `updated_at` = `created_at`;--> statement-breakpoint
UPDATE `interview` SET `calendar_dirty` = 1 WHERE `outcome` = 'pending' AND `starts_at` IS NOT NULL AND julianday(`starts_at`) > julianday('now');
