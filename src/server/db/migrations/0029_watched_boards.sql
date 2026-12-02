CREATE TABLE `watched_board` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`slug` text NOT NULL,
	`company` text NOT NULL,
	`url` text NOT NULL,
	`added_at` integer NOT NULL,
	`last_checked_at` integer,
	`last_error` text,
	`last_failed_at` integer,
	`open_roles` integer DEFAULT 0 NOT NULL,
	`matching` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `watched_board_kind_slug_idx` ON `watched_board` (`kind`,`slug`);--> statement-breakpoint
ALTER TABLE `match` ADD `breakdown` text;--> statement-breakpoint
ALTER TABLE `match` ADD `outside` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `match` ADD `description` text;--> statement-breakpoint
ALTER TABLE `match` ADD `posted_at` integer;--> statement-breakpoint
ALTER TABLE `match` ADD `pay` text;--> statement-breakpoint
ALTER TABLE `match` ADD `watched_board_id` integer REFERENCES watched_board(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `match` ADD `gone_at` integer;--> statement-breakpoint
ALTER TABLE `match` ADD `other_sources` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
CREATE INDEX `match_review_idx` ON `match` (`state`,`outside`,`quick_fit`);