CREATE TABLE `resume_company` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`location` text,
	`positioning` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resume_company_name_unique` ON `resume_company` (`name`);--> statement-breakpoint
CREATE TABLE `tailored_doc` (
	`id` integer PRIMARY KEY NOT NULL,
	`job_id` integer NOT NULL,
	`kind` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tailored_doc_job_kind` ON `tailored_doc` (`job_id`,`kind`);--> statement-breakpoint
CREATE TABLE `tailored_doc_version` (
	`id` integer PRIMARY KEY NOT NULL,
	`doc_id` integer NOT NULL,
	`n` integer NOT NULL,
	`content` text NOT NULL,
	`cause` text NOT NULL,
	`restored_from` integer,
	`provider` text,
	`model` text,
	`approved_at` integer,
	`pdf_stored_name` text,
	`pdf_source` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`doc_id`) REFERENCES `tailored_doc`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `profile_fact` ADD `group_label` text;--> statement-breakpoint
ALTER TABLE `profile_fact` ADD `location` text;--> statement-breakpoint
ALTER TABLE `profile_fact` ADD `base` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `profile_fact` ADD `base_position` integer;--> statement-breakpoint
UPDATE `profile_fact` SET `base` = 1, `base_position` = (SELECT count(*) FROM `profile_fact` p WHERE p.`source` = 'resume_pdf' AND p.`id` <= `profile_fact`.`id`) WHERE `source` = 'resume_pdf';
