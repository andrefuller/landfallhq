ALTER TABLE `draft` ADD `opened_at` integer;--> statement-breakpoint
ALTER TABLE `draft` ADD `gone_at` integer;--> statement-breakpoint
ALTER TABLE `draft` ADD `leftover` text;--> statement-breakpoint
ALTER TABLE `draft` ADD `own_email` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `draft` ADD `sent_message_id` text;--> statement-breakpoint
ALTER TABLE `draft` ADD `sent_at` integer;