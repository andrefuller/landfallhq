CREATE TABLE `calendar_ask` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`event_id` text NOT NULL,
	`job_id` integer NOT NULL,
	`interview_id` integer,
	`title` text DEFAULT '' NOT NULL,
	`starts_at` text NOT NULL,
	`duration_min` integer NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`created_at` integer NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`interview_id`) REFERENCES `interview`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_ask_event_kind_idx` ON `calendar_ask` (`event_id`,`kind`);