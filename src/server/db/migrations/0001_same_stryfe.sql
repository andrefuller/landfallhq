CREATE TABLE `application` (
	`id` integer PRIMARY KEY NOT NULL,
	`job_id` integer NOT NULL,
	`date` text NOT NULL,
	`method` text,
	`contact_info` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `application_job_id_unique` ON `application` (`job_id`);--> statement-breakpoint
CREATE TABLE `attachment` (
	`id` integer PRIMARY KEY NOT NULL,
	`dol_activity_id` integer NOT NULL,
	`file_name` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`stored_name` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`dol_activity_id`) REFERENCES `dol_activity`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `company` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`website` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `company_name_lower_idx` ON `company` (lower("name"));--> statement-breakpoint
CREATE TABLE `contact` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`title` text,
	`company` text,
	`email` text,
	`phone` text,
	`linkedin_url` text,
	`notes` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `dol_activity` (
	`id` integer PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`state` text NOT NULL,
	`date` text NOT NULL,
	`position` text DEFAULT '' NOT NULL,
	`employer` text DEFAULT '' NOT NULL,
	`person_name_title` text DEFAULT '' NOT NULL,
	`method` text DEFAULT '' NOT NULL,
	`contact_info` text DEFAULT '' NOT NULL,
	`result` text DEFAULT '' NOT NULL,
	`activity` text DEFAULT '' NOT NULL,
	`origin` text NOT NULL,
	`origin_id` integer,
	`job_id` integer,
	`logged_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `dol_week` (
	`week_start` text PRIMARY KEY NOT NULL,
	`collapse_repeats` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `interaction` (
	`id` integer PRIMARY KEY NOT NULL,
	`contact_id` integer,
	`job_id` integer,
	`kind` text NOT NULL,
	`date` text NOT NULL,
	`summary` text NOT NULL,
	`next_steps` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`contact_id`) REFERENCES `contact`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `interview` (
	`id` integer PRIMARY KEY NOT NULL,
	`job_id` integer NOT NULL,
	`round` integer,
	`kind` text NOT NULL,
	`starts_at` text,
	`duration_min` integer,
	`location` text,
	`people` text,
	`prep_notes` text,
	`outcome` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `job` (
	`id` integer PRIMARY KEY NOT NULL,
	`company_id` integer,
	`title` text NOT NULL,
	`location` text,
	`work_mode` text,
	`salary_min` integer,
	`salary_max` integer,
	`description` text,
	`apply_method` text,
	`apply_target` text,
	`source` text,
	`source_url` text,
	`status_id` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`last_activity_at` integer NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `company`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`status_id`) REFERENCES `status`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `job_contact` (
	`job_id` integer NOT NULL,
	`contact_id` integer NOT NULL,
	`role` text,
	PRIMARY KEY(`job_id`, `contact_id`),
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`contact_id`) REFERENCES `contact`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `job_status_event` (
	`id` integer PRIMARY KEY NOT NULL,
	`job_id` integer NOT NULL,
	`from_status_id` integer,
	`to_status_id` integer NOT NULL,
	`at` integer NOT NULL,
	`reason` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `status` (
	`id` integer PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`role` text,
	`position` integer NOT NULL,
	`is_end` integer DEFAULT false NOT NULL,
	`hidden` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `status_role_unique` ON `status` (`role`);--> statement-breakpoint
CREATE TABLE `task` (
	`id` integer PRIMARY KEY NOT NULL,
	`job_id` integer,
	`contact_id` integer,
	`title` text NOT NULL,
	`due_date` text,
	`done_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`contact_id`) REFERENCES `contact`(`id`) ON UPDATE no action ON DELETE set null
);
