CREATE TABLE `profile_fact` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`parent_id` integer,
	`company` text,
	`title` text,
	`text` text,
	`start_year` integer,
	`start_month` integer,
	`end_year` integer,
	`end_month` integer,
	`is_current` integer,
	`source` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `profile_fact`(`id`) ON UPDATE no action ON DELETE cascade
);
