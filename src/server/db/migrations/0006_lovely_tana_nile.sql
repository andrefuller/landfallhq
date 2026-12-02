ALTER TABLE `company` ADD `website_source` text;--> statement-breakpoint
ALTER TABLE `company` ADD `logo_stored_name` text;--> statement-breakpoint
ALTER TABLE `company` ADD `logo_mime` text;--> statement-breakpoint
ALTER TABLE `company` ADD `size` text;--> statement-breakpoint
ALTER TABLE `company` ADD `industry` text;--> statement-breakpoint
ALTER TABLE `company` ADD `description` text;--> statement-breakpoint
ALTER TABLE `company` ADD `edited_fields` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `company` ADD `fetched_at` integer;--> statement-breakpoint
ALTER TABLE `company` ADD `fetch_error` text;