-- Contacts added from New outreach before this were saved with the company's name but no link,
-- so they showed no logo. Link each unlinked contact to the company of that name (any case); a
-- name with no company stays unlinked, and no company is created.
UPDATE `contact` SET `company_id` = (
	SELECT `id` FROM `company` WHERE lower(`company`.`name`) = lower(trim(`contact`.`company`))
	ORDER BY `id` LIMIT 1
)
WHERE `company_id` IS NULL AND trim(coalesce(`company`, '')) <> '';
