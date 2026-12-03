-- The built-in Ghosted end status, right after Withdrawn, for installs that predate it. An empty
-- table is left alone: the seed fills it after migrations, and only when it is empty.
UPDATE `status` SET `role` = 'ghosted', `is_end` = 1
WHERE `id` = (
	SELECT min(`id`) FROM `status` WHERE `role` IS NULL AND lower(trim(`label`)) = 'ghosted'
)
AND NOT EXISTS (SELECT 1 FROM `status` WHERE `role` = 'ghosted');
--> statement-breakpoint
UPDATE `status` SET `position` = `position` + 1
WHERE NOT EXISTS (SELECT 1 FROM `status` WHERE `role` = 'ghosted')
AND `position` > (SELECT `position` FROM `status` WHERE `role` = 'withdrawn');
--> statement-breakpoint
INSERT INTO `status` (`label`, `role`, `position`, `is_end`, `hidden`)
SELECT 'Ghosted', 'ghosted',
	coalesce(
		(SELECT `position` + 1 FROM `status` WHERE `role` = 'withdrawn'),
		(SELECT max(`position`) + 1 FROM `status`)
	),
	1, 0
WHERE EXISTS (SELECT 1 FROM `status`)
AND NOT EXISTS (SELECT 1 FROM `status` WHERE `role` = 'ghosted');
