-- Two unique indexes, each after a dedupe that loses nothing a user can see.
-- resume_company: names equal ignoring (ASCII) case merge into the lowest id, which is the row
-- upsertCompany already updates and the resume reads. It keeps its own location and positioning,
-- or takes the first non-blank one of a duplicate. Nothing references resume_company by id.
UPDATE `resume_company` SET
	`location` = coalesce(nullif(`location`, ''), (
		SELECT `o`.`location` FROM `resume_company` `o`
		WHERE lower(`o`.`name`) = lower(`resume_company`.`name`) AND nullif(`o`.`location`, '') IS NOT NULL
		ORDER BY `o`.`id` LIMIT 1
	), `location`),
	`positioning` = coalesce(nullif(`positioning`, ''), (
		SELECT `o`.`positioning` FROM `resume_company` `o`
		WHERE lower(`o`.`name`) = lower(`resume_company`.`name`) AND nullif(`o`.`positioning`, '') IS NOT NULL
		ORDER BY `o`.`id` LIMIT 1
	), `positioning`)
WHERE `id` = (SELECT min(`m`.`id`) FROM `resume_company` `m` WHERE lower(`m`.`name`) = lower(`resume_company`.`name`));--> statement-breakpoint
DELETE FROM `resume_company`
WHERE `id` > (SELECT min(`m`.`id`) FROM `resume_company` `m` WHERE lower(`m`.`name`) = lower(`resume_company`.`name`));--> statement-breakpoint
DROP INDEX `resume_company_name_unique`;--> statement-breakpoint
CREATE UNIQUE INDEX `resume_company_name_lower` ON `resume_company` (lower("name"));--> statement-breakpoint
-- tailored_doc_version: a document with two versions of the same number is renumbered 1, 2, 3…
-- by number, then id, so every version is kept in its order. A "restored from vN" there follows
-- its source (the first version that had that number). Documents without a duplicate are untouched.
CREATE TEMP TABLE `_m3a_version_n` AS
	SELECT `id`, `doc_id`, `n`, row_number() OVER (PARTITION BY `doc_id` ORDER BY `n`, `id`) AS `new_n`
	FROM `tailored_doc_version`
	WHERE `doc_id` IN (SELECT `doc_id` FROM `tailored_doc_version` GROUP BY `doc_id`, `n` HAVING count(*) > 1);--> statement-breakpoint
UPDATE `tailored_doc_version` SET `restored_from` = coalesce((
	SELECT `m`.`new_n` FROM `_m3a_version_n` `m`
	WHERE `m`.`doc_id` = `tailored_doc_version`.`doc_id` AND `m`.`n` = `tailored_doc_version`.`restored_from`
	ORDER BY `m`.`id` LIMIT 1
), `restored_from`)
WHERE `restored_from` IS NOT NULL AND `id` IN (SELECT `id` FROM `_m3a_version_n`);--> statement-breakpoint
UPDATE `tailored_doc_version` SET `n` = (SELECT `m`.`new_n` FROM `_m3a_version_n` `m` WHERE `m`.`id` = `tailored_doc_version`.`id`)
WHERE `id` IN (SELECT `id` FROM `_m3a_version_n`);--> statement-breakpoint
DROP TABLE `_m3a_version_n`;--> statement-breakpoint
CREATE UNIQUE INDEX `tailored_doc_version_doc_n` ON `tailored_doc_version` (`doc_id`,`n`);
