ALTER TABLE `company` ADD `doc_color` text;--> statement-breakpoint
ALTER TABLE `job` ADD `use_company_color` integer DEFAULT false NOT NULL;