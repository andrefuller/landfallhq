ALTER TABLE `mail_message` ADD `interview_id` integer REFERENCES interview(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `mail_message` ADD `handled_at` integer;--> statement-breakpoint
ALTER TABLE `proposal` ADD `evidence` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `proposal` ADD `undo` text;--> statement-breakpoint
ALTER TABLE `mail_message` ADD `planned_at` integer;--> statement-breakpoint
ALTER TABLE `mail_message` ADD `read_fails` integer DEFAULT 0 NOT NULL;