CREATE TABLE `proposal` (
	`id` integer PRIMARY KEY NOT NULL,
	`mail_message_id` integer NOT NULL,
	`job_id` integer NOT NULL,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`created_at` integer NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`mail_message_id`) REFERENCES `mail_message`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `proposal_state_idx` ON `proposal` (`state`);--> statement-breakpoint
CREATE INDEX `proposal_job_idx` ON `proposal` (`job_id`);--> statement-breakpoint
ALTER TABLE `interaction` ADD `gmail_message_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `interaction_gmail_message_id_unique` ON `interaction` (`gmail_message_id`);