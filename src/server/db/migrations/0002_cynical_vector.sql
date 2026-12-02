PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_job` (
	`id` integer PRIMARY KEY NOT NULL,
	`company_id` integer NOT NULL,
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
INSERT INTO `__new_job`("id", "company_id", "title", "location", "work_mode", "salary_min", "salary_max", "description", "apply_method", "apply_target", "source", "source_url", "status_id", "created_at", "updated_at", "last_activity_at") SELECT "id", "company_id", "title", "location", "work_mode", "salary_min", "salary_max", "description", "apply_method", "apply_target", "source", "source_url", "status_id", "created_at", "updated_at", "last_activity_at" FROM `job`;--> statement-breakpoint
DROP TABLE `job`;--> statement-breakpoint
ALTER TABLE `__new_job` RENAME TO `job`;--> statement-breakpoint
PRAGMA foreign_keys=ON;