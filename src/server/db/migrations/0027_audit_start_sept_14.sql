-- The DOL audit starts the week of 2026-09-14, not 2026-09-01. A saved Google setting still on the
-- old default moves to the new one; any other start date is his own choice and stays.
UPDATE `setting` SET `value` = json_set(`value`, '$.auditStart', '2026-09-14')
WHERE `key` = 'google' AND json_extract(`value`, '$.auditStart') = '2026-09-01';
