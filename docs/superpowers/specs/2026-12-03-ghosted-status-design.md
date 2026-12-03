# Ghosted status and days quiet on closed jobs

Date: 2026-12-03. Size: a small change.

## Intent

Some companies stop answering. Today such a job can only sit in Applied or Recruiter Screen, or be
filed under Withdrawn, which says the wrong thing. A built-in **Ghosted** end status names what
happened. Closed jobs (any end status) also keep showing how long they have been quiet, and
Settings controls whether they do and what the count measures.

## Goals

- **Ghosted is built in** for every install, like Rejected: an end status with role `ghosted`,
  right after Withdrawn.
- **Closed jobs show a count** on their pipeline rows, by default "Nd quiet", counted since the
  last contact (the same number open jobs show today).
- **Settings → Statuses** has one choice for closed jobs: **Since last contact** (default),
  **Since it closed**, or **Off**.

## Non-goals

- Today's one-tap **Withdraw** for jobs quiet 21+ days is unchanged. It does not move jobs to
  Ghosted, and the DOL "refused" logic that reads Withdrawn is untouched.
- No automatic moves into Ghosted.
- Open jobs' badge is unchanged, including its warning tone for Applied and Recruiter Screen.
- Closed groups still start collapsed, and closed jobs still show only with Show closed (or a
  status filter). The count shows on their rows when those rows are on screen.

## Approaches

- **A. One setting for all end statuses (picked).** One new field on the existing pipeline
  settings and one dropdown in the status editor. The smallest change; every end status counts
  from the same day.
- **B. A choice on each end status.** A new column on `status` and a control per row in the
  editor, so Ghosted could count from the last contact and Rejected from the day it closed. More
  schema and a busier editor for a difference not needed now.
- Ghosted itself has one sensible way: a built-in status added by seed and by migration. Adding it
  only to the seed would leave existing installs without it.

## Design

**Ghosted status**

- Add `['Ghosted', 'ghosted', true]` after Withdrawn in `DEFAULT_STATUSES` (`src/server/db/seed.ts`)
  for new installs.
- A data migration adds it to existing installs, only when the `status` table already has rows.
  Migrations run before the seed, and the seed only fills an empty table, so an insert into an
  empty table would stop the seed from adding the other defaults.
  - If a status with no role is labelled "Ghosted" (any case, trimmed), the first one becomes the
    built-in: role `ghosted`, `is_end` true. Its jobs, label and position stay.
  - Otherwise a new row is inserted, placed right after Withdrawn: statuses after Withdrawn move
    down one position. With no Withdrawn (it can't be deleted, only hidden), it goes last.
  - It does nothing when a `ghosted` role already exists.
- Like other built-ins, it can be renamed or hidden but not deleted. Moving a job into it closes the
  job as any end status does (drafts dismissed, upcoming rounds cancelled).

**The setting**

- `pipelineSettings` (`src/shared/api.ts`) gains
  `closedQuiet: z.enum(['last_contact', 'closed', 'off']).default('last_contact')`.
- The status editor shows it as one labelled select, "Closed jobs show", with **Days quiet (since
  last contact)**, **Days since closed**, and **Nothing**.
- Saving either pipeline field (this one or where new jobs start) must keep the other. The editor
  sends only `startStatusId` today, so the builder checks whether `PUT /api/settings` replaces the
  whole `pipeline` object and sends both fields if it does.

**The count**

- The job list (`listJobs` in `src/server/jobs/repo.ts`) adds `closedOn` to each closed job: the
  date (in the DOL time zone, like `lastContact`) of the latest `job_status_event` into its current
  status. With no such event (a job created straight into an end status), it uses the job's
  `updatedAt`. Open jobs get `null`.
- The pipeline row (`QuietBadge` in `src/web/pages/Pipeline.tsx`) for a closed job:
  - `last_contact`: "Nd quiet", as now, never in the warning tone.
  - `closed`: "closed Nd ago", with the closing date in its tooltip.
  - `off`: no badge.

## Left to the builder

- The migration's SQL and number (next is 0058), and a test that runs it on a database with the
  eight old defaults, on one with a custom "Ghosted", and on a fresh one.
- Tests for the setting's default, each of the three badge modes, and `closedOn` (with and without
  a status event).
- Whether the AI Ask lookups (`src/server/ask/lookups.ts`) need anything: they read `daysQuiet`,
  which keeps its meaning.
- A line in the docs if a page lists the built-in statuses or the Settings → Statuses controls.
