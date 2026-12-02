CREATE TABLE `interview_brief` (
	`interview_id` integer PRIMARY KEY NOT NULL,
	`content` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`input_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`interview_id`) REFERENCES `interview`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `contact` ADD `booking_url` text;--> statement-breakpoint
ALTER TABLE `contact` ADD `company_id` integer REFERENCES company(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `interaction` ADD `channel` text;--> statement-breakpoint
ALTER TABLE `interaction` ADD `direction` text;--> statement-breakpoint
ALTER TABLE `job` ADD `notes` text;--> statement-breakpoint
UPDATE `interaction` SET `channel` = CASE `kind` WHEN 'call' THEN 'phone' WHEN 'email' THEN 'email' WHEN 'meeting' THEN 'in_person' WHEN 'message' THEN 'other' ELSE NULL END;--> statement-breakpoint
UPDATE `contact` SET `company_id` = (SELECT `id` FROM `company` WHERE lower(`company`.`name`) = lower(trim(`contact`.`company`))) WHERE `contact`.`company` IS NOT NULL;