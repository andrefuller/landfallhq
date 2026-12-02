ALTER TABLE `profile_fact` ADD `hand_made` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Backfill: a manual fact never updated since it was created was made by hand. An imported fact
-- turns manual only through an edit, which moves updated_at, so it stays untrusted. A hand-made
-- fact edited since also stays untrusted (fail safe; re-adding it restores trust).
UPDATE `profile_fact` SET `hand_made` = 1 WHERE `source` = 'manual' AND `created_at` = `updated_at`;
