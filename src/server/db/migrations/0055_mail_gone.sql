ALTER TABLE `mail_message` ADD `gone_at` integer;--> statement-breakpoint
-- Emails the attachment check found deleted from Gmail were stored as having none. Check every
-- "none" again, so a deleted one is marked deleted instead.
UPDATE `mail_message` SET `attachments` = NULL WHERE `attachments` = '[]';
