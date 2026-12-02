CREATE TABLE `analytics_summary` (
	`key` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`paragraphs` text NOT NULL,
	`dropped` integer NOT NULL,
	`inputs_hash` text NOT NULL
);
