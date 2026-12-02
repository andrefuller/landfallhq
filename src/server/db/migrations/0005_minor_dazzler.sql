ALTER TABLE `job` ADD `must_haves` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `job` ADD `nice_to_haves` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `job` ADD `fit_score` integer;--> statement-breakpoint
ALTER TABLE `job` ADD `fit_breakdown` text;--> statement-breakpoint
ALTER TABLE `job` ADD `fit_scored_at` integer;