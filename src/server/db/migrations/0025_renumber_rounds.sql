-- Rounds were numbered in the order they were added; number each job's rounds by start time instead
-- (no time last, then by id), as renumberRounds does from now on. julianday() reads Z and ±HH:MM.
UPDATE `interview` SET `round` = (
	SELECT `n` FROM (
		SELECT `id`, row_number() OVER (
			PARTITION BY `job_id`
			ORDER BY julianday(`starts_at`) IS NULL, julianday(`starts_at`), `id`
		) AS `n`
		FROM `interview`
	) AS `r`
	WHERE `r`.`id` = `interview`.`id`
);
