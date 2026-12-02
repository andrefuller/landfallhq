CREATE TABLE `offer` (
	`id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`job_id` integer,
	`label` text,
	`base_salary` integer,
	`signing_bonus` integer,
	`bonus_target_pct` real,
	`equity_grant` integer,
	`vest_years` integer DEFAULT 4 NOT NULL,
	`cliff_months` integer DEFAULT 12 NOT NULL,
	`match_pct` real,
	`match_cap` integer,
	`health_premium_monthly` integer,
	`pto_days` integer,
	`work_mode` text,
	`work_note` text,
	`start_date` text,
	`answer_by` text,
	`notes` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `job`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "offer_kind_shape" CHECK(("offer"."kind" = 'offer' and "offer"."job_id" is not null) or ("offer"."kind" = 'baseline' and "offer"."job_id" is null and "offer"."label" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `offer_job_id_unique` ON `offer` (`job_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `offer_one_baseline_idx` ON `offer` (`kind`) WHERE "offer"."kind" = 'baseline';--> statement-breakpoint
CREATE TABLE `offer_weigh` (
	`id` integer PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`points` text NOT NULL,
	`dropped` integer NOT NULL,
	`inputs_hash` text NOT NULL
);
