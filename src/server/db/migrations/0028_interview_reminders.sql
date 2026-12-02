CREATE TABLE `push_sent` (
	`key` text PRIMARY KEY NOT NULL,
	`sent_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `interview` ADD `remind_evening` integer;--> statement-breakpoint
ALTER TABLE `interview` ADD `remind_minutes` integer;