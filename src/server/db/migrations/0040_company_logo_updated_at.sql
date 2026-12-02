ALTER TABLE `company` ADD `logo_updated_at` integer;--> statement-breakpoint
-- fetched_at was the logo URL's cache-buster: keep every existing logo URL as it was.
UPDATE `company` SET `logo_updated_at` = `fetched_at` WHERE `logo_stored_name` IS NOT NULL;
