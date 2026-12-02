ALTER TABLE `draft` ADD `resume_version_id` integer REFERENCES tailored_doc_version(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `interview` ADD `thank_you_failed_at` integer;