-- First and last name move from the DOL settings to Profile → Contact details, so the Today greeting
-- and spotting yourself in mail work with DOL tracking off. A saved name is copied over, then
-- removed from the DOL settings.
UPDATE `setting` SET `value` = json_set(`value`,
	'$.firstName', coalesce((SELECT json_extract(`value`, '$.firstName') FROM `setting` WHERE `key` = 'dol'), ''),
	'$.lastName', coalesce((SELECT json_extract(`value`, '$.lastName') FROM `setting` WHERE `key` = 'dol'), ''))
WHERE `key` = 'contact'
	AND EXISTS (SELECT 1 FROM `setting` WHERE `key` = 'dol'
		AND (coalesce(json_extract(`value`, '$.firstName'), '') != '' OR coalesce(json_extract(`value`, '$.lastName'), '') != ''));
--> statement-breakpoint
INSERT INTO `setting` (`key`, `value`, `updated_at`)
SELECT 'contact', json_object(
		'firstName', coalesce(json_extract(`value`, '$.firstName'), ''),
		'lastName', coalesce(json_extract(`value`, '$.lastName'), '')),
	CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM `setting`
WHERE `key` = 'dol'
	AND (coalesce(json_extract(`value`, '$.firstName'), '') != '' OR coalesce(json_extract(`value`, '$.lastName'), '') != '')
	AND NOT EXISTS (SELECT 1 FROM `setting` WHERE `key` = 'contact');
--> statement-breakpoint
UPDATE `setting` SET `value` = json_remove(`value`, '$.firstName', '$.lastName') WHERE `key` = 'dol';
