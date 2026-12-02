CREATE TABLE `mail_message` (
	`id` integer PRIMARY KEY NOT NULL,
	`gmail_id` text NOT NULL,
	`thread_id` text NOT NULL,
	`kind` text NOT NULL,
	`from_email` text NOT NULL,
	`from_name` text DEFAULT '' NOT NULL,
	`to` text DEFAULT '[]' NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`date` integer NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`job_id` integer,
	`contact_id` integer,
	`state` text NOT NULL,
	`signal` text,
	`summary` text,
	`error` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`contact_id`) REFERENCES `contact`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mail_message_gmail_id_unique` ON `mail_message` (`gmail_id`);--> statement-breakpoint
CREATE TABLE `match` (
	`id` integer PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`text_key` text NOT NULL,
	`board_id` text,
	`source` text NOT NULL,
	`title` text NOT NULL,
	`company` text NOT NULL,
	`location` text,
	`url` text NOT NULL,
	`quick_fit` integer NOT NULL,
	`why` text DEFAULT '' NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`seen_count` integer DEFAULT 1 NOT NULL,
	`mail_message_id` integer,
	`state` text DEFAULT 'new' NOT NULL,
	`job_id` integer,
	`duplicate_job_id` integer,
	FOREIGN KEY (`mail_message_id`) REFERENCES `mail_message`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`duplicate_job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `match_key_unique` ON `match` (`key`);--> statement-breakpoint
CREATE INDEX `match_text_key_idx` ON `match` (`text_key`);--> statement-breakpoint
CREATE INDEX `match_state_idx` ON `match` (`state`);