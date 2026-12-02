ALTER TABLE `interview` ADD `time_updated_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `interview` SET `time_updated_at` = `updated_at`;
