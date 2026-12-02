CREATE TABLE `audit_candidate` (
	`id` integer PRIMARY KEY NOT NULL,
	`gmail_id` text NOT NULL,
	`kind` text NOT NULL,
	`date` text NOT NULL,
	`week_start` text NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`from_name` text DEFAULT '' NOT NULL,
	`from_email` text DEFAULT '' NOT NULL,
	`employer` text DEFAULT '' NOT NULL,
	`position` text DEFAULT '' NOT NULL,
	`method` text DEFAULT '' NOT NULL,
	`contact_info` text DEFAULT '' NOT NULL,
	`company_id` integer,
	`job_id` integer,
	`state` text NOT NULL,
	`dol_activity_id` integer,
	`duplicate_of` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `company`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`dol_activity_id`) REFERENCES `dol_activity`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`duplicate_of`) REFERENCES `dol_activity`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `audit_candidate_gmail_id_unique` ON `audit_candidate` (`gmail_id`);--> statement-breakpoint
CREATE INDEX `audit_candidate_week_idx` ON `audit_candidate` (`week_start`,`state`);