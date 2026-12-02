CREATE TABLE `wrap_up` (
	`id` integer PRIMARY KEY NOT NULL,
	`job_id` integer NOT NULL,
	`created_at` integer NOT NULL,
	`done` text DEFAULT '[]' NOT NULL,
	`dismissed_at` integer,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wrap_up_job_id_unique` ON `wrap_up` (`job_id`);--> statement-breakpoint
ALTER TABLE `match` ADD `decided_at` integer;