PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_application` (
	`id` integer PRIMARY KEY NOT NULL,
	`job_id` integer NOT NULL,
	`date` text NOT NULL,
	`method` text,
	`contact_info` text,
	`resume_version_id` integer,
	`cover_version_id` integer,
	`answers_version_id` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`resume_version_id`) REFERENCES `tailored_doc_version`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`cover_version_id`) REFERENCES `tailored_doc_version`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`answers_version_id`) REFERENCES `tailored_doc_version`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_application`("id", "job_id", "date", "method", "contact_info", "resume_version_id", "cover_version_id", "answers_version_id", "created_at") SELECT "id", "job_id", "date", "method", "contact_info", "resume_version_id", "cover_version_id", "answers_version_id", "created_at" FROM `application`;--> statement-breakpoint
DROP TABLE `application`;--> statement-breakpoint
ALTER TABLE `__new_application` RENAME TO `application`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `application_job_id_unique` ON `application` (`job_id`);