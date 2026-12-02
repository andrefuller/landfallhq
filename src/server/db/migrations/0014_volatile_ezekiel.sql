CREATE TABLE `schedule_state` (
	`job` text PRIMARY KEY NOT NULL,
	`last_run_at` integer,
	`last_outcome` text NOT NULL,
	`last_counts` text DEFAULT '{}' NOT NULL,
	`last_error` text
);
--> statement-breakpoint
CREATE TABLE `sync_state` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
