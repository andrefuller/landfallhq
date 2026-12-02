CREATE TABLE `draft` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`job_id` integer NOT NULL,
	`interview_id` integer,
	`contact_id` integer,
	`state` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`issues` text DEFAULT '[]' NOT NULL,
	`not_claims` text DEFAULT '[]' NOT NULL,
	`gmail_draft_id` text,
	`gmail_message_id` text,
	`gmail_thread_id` text,
	`in_reply_to` text,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`interview_id`) REFERENCES `interview`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`contact_id`) REFERENCES `contact`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `draft_state_idx` ON `draft` (`state`);--> statement-breakpoint
CREATE INDEX `draft_job_idx` ON `draft` (`job_id`);--> statement-breakpoint
ALTER TABLE `dol_activity` ADD `source_message_id` text;