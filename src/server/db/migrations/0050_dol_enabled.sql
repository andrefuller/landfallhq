-- DOL tracking became optional (docs/specs/2026-11-18-dol-off-switch-design.md). New installs start
-- off; an install that already logged DOL activity stays on.
UPDATE `setting` SET `value` = json_set(`value`, '$.enabled', json('true'))
WHERE `key` = 'dol' AND EXISTS (SELECT 1 FROM `dol_activity`);
--> statement-breakpoint
INSERT INTO `setting` (`key`, `value`, `updated_at`)
SELECT 'dol', '{"enabled":true}', CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE EXISTS (SELECT 1 FROM `dol_activity`) AND NOT EXISTS (SELECT 1 FROM `setting` WHERE `key` = 'dol');
