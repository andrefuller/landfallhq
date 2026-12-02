ALTER TABLE `job` ADD `uid` text;--> statement-breakpoint
ALTER TABLE `tailored_doc_version` ADD `uid` text;--> statement-breakpoint
UPDATE `job` SET `uid` = lower(hex(randomblob(16))) WHERE `uid` IS NULL;--> statement-breakpoint
UPDATE `tailored_doc_version` SET `uid` = lower(hex(randomblob(16))) WHERE `uid` IS NULL;
