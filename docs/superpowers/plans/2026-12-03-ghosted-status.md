# Ghosted status and days quiet on closed jobs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A built-in Ghosted end status, and a configurable count (days quiet, days since closed, or
nothing) on closed jobs' pipeline rows.

**Architecture:** Ghosted is a seeded status plus a data migration for existing installs. The count
is one new pipeline setting (`closedQuiet`), merged on save like `dol`. The job list gains
`closedOn` from `job_status_event`, and `QuietBadge` picks what to show from the setting.

**Tech Stack:** TypeScript, Hono, Drizzle (SQLite, better-sqlite3), zod 4, React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-ghosted-status-design.md`

## Global Constraints

- Role `ghosted`, label `Ghosted`, `is_end` true, placed right after Withdrawn.
- Setting: `pipeline.closedQuiet`, one of `'last_contact' | 'closed' | 'off'`, default `'last_contact'`.
- Badge copy: `{n}d quiet` (last contact), `closed {n}d ago` (closed), none (off). A closed job's
  badge never uses the warning tone.
- Select label "Closed jobs show"; options "Days quiet (since last contact)", "Days since closed",
  "Nothing".
- Today's Withdraw button, open jobs' badge and collapsed closed groups are unchanged.
- Before a PR: `pnpm check && pnpm typecheck && TZ=UTC pnpm test && pnpm build`. Tests use made-up
  companies and people.

## Review Focus

1. Saving "where new jobs start" after choosing **Nothing** must keep **Nothing** (zod 4 `partial()`
   still fills defaults, so the patch schema has none). Test in Task 2.
2. A custom status labelled " ghosted " (other case, spaces) is adopted, not duplicated, and keeps its
   jobs. Test in Task 1.
3. Custom statuses placed after Withdrawn move down one, so Ghosted sits right after Withdrawn and
   positions stay unique. Test in Task 1.
4. A fresh database still seeds all nine defaults (the migration must skip an empty table). Test in
   Task 1.
5. A job closed, reopened and closed again counts from the latest move into its current status; one
   created straight into an end status uses `updatedAt`. Test in Task 3.

---

### Task 1: Ghosted status (seed and migration)

**Files:**
- Modify: `src/server/db/seed.ts` (add `['Ghosted', 'ghosted', true]` after Withdrawn)
- Create: `src/server/db/migrations/0058_ghosted_status.sql`, plus its `meta/_journal.json` entry
  (idx 58, tag `0058_ghosted_status`); copy `0057_snapshot.json` to `0058_snapshot.json` with a new id
  and `prevId` set to 0057's id (no schema change)
- Test: `src/server/db/seed.test.ts`, `src/server/db/client.test.ts`

**Interfaces:** Produces the `ghosted` role. Nothing else depends on it in code.

- [ ] **Step 1: Write the failing tests**
  - `seed.test.ts` "seeds 9 statuses…": expected list gains `['Ghosted', 'ghosted', true]` last;
    "is idempotent" expects 9.
  - `client.test.ts` "migration 0058", using the partial-journal pattern (entries `slice(0, 58)`):
    - eight old defaults (positions 0–7) plus a custom `Phone Screen` at position 8 → after
      `openDb`: Ghosted at position 8 with `is_end` 1, Phone Screen at 9, positions unique.
    - eight old defaults plus a custom `' ghosted '` (role null, `is_end` 0, position 8) holding one
      job → that row gets role `ghosted` and `is_end` 1, label and job unchanged; 9 statuses total.
    - running it again (or with a `ghosted` role present) changes nothing.
- [ ] **Step 2: Run** `TZ=UTC pnpm vitest run src/server/db` → the new tests fail.
- [ ] **Step 3: Write the migration** as statements split by `--> statement-breakpoint`. Each one is
  guarded so it does nothing when the table is empty or a `ghosted` role exists:
  1. adopt: set role `ghosted` and `is_end` 1 on the lowest-id row with role null and
     `lower(trim(label)) = 'ghosted'`;
  2. make room: positions greater than Withdrawn's move up by one (when no `ghosted` role yet);
  3. insert `Ghosted` at Withdrawn's position + 1, or max + 1 with no Withdrawn (when no `ghosted`
     role yet).
- [ ] **Step 4: Run** `TZ=UTC pnpm vitest run src/server/db` → pass.
- [ ] **Step 5: Commit** `feat: add a built-in Ghosted status`.

### Task 2: The closedQuiet setting

**Files:**
- Modify: `src/shared/api.ts` (pipeline fields, settings, patch, `settingsPatch`)
- Modify: `src/server/routes/settings.ts` (merge `pipeline` like `dol`)
- Modify: `src/web/features/settings/StatusEditor.tsx` (the select)
- Test: `src/server/routes/settings.test.ts`, `src/web/pages/Settings.test.tsx`

**Interfaces:**
- Produces: `ClosedQuiet = 'last_contact' | 'closed' | 'off'` exported from `src/shared/api.ts`;
  `Settings['pipeline']` is `{ startStatusId: number | null; closedQuiet: ClosedQuiet }`.

- [ ] **Step 1: Write the failing tests**
  - route: a fresh GET has `pipeline.closedQuiet === 'last_contact'`; PUT
    `{ pipeline: { closedQuiet: 'off' } }`, then PUT `{ pipeline: { startStatusId: <Saved id> } }`,
    then GET → `closedQuiet` is still `'off'` and `startStatusId` is the Saved id; PUT
    `{ pipeline: { closedQuiet: 'never' } }` → 400.
  - Settings page: the "Closed jobs show" select shows "Days quiet (since last contact)" by default;
    choosing "Nothing" sends `PUT /api/settings` with `{ pipeline: { closedQuiet: 'off' } }`.
- [ ] **Step 2: Run** the two test files → fail.
- [ ] **Step 3: Implement**: `pipelineFields` without defaults; `pipelineSettings` with defaults
  (`startStatusId` null, `closedQuiet` `'last_contact'`); `pipelinePatch = z.object(pipelineFields).partial()`
  used in `settingsPatch`; the route merges `pipeline` into the saved value. The editor's select
  saves on change, through the same request helper the start-status button uses.
- [ ] **Step 4: Run** → pass.
- [ ] **Step 5: Commit** `feat: choose what closed jobs' rows count`.

### Task 3: closedOn on the job list

**Files:**
- Modify: `src/shared/api.ts` (`JobListItem.closedOn: string | null`, documented)
- Modify: `src/server/jobs/repo.ts` (`listJobs`)
- Test: the existing `listJobs` tests (`src/server/jobs/jobs.test.ts`, or wherever `listJobs` is
  already exercised)

**Interfaces:** Produces `JobListItem.closedOn`: `YYYY-MM-DD` in the DOL time zone for a job in an
end status, else `null`.

- [ ] **Step 1: Write the failing tests**
  - open job → `closedOn` null.
  - job moved to Rejected on day D (via `setStatus`) → `closedOn` = D.
  - Rejected on D1, back to Interviewing, Ghosted on D2 → D2.
  - job inserted directly with an end status and no event, `updatedAt` on D3 → D3.
- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement**: one query for the latest `job_status_event.at` per job where
  `to_status_id` equals the job's current status (only end-status jobs, honouring `only`); format
  with `dateIn(..., tz)` like `lastContact`; fall back to `job.updatedAt`.
- [ ] **Step 4: Run** → pass.
- [ ] **Step 5: Commit** `feat: give closed jobs their closing day`.

### Task 4: The badge on closed rows

**Files:**
- Modify: `src/web/features/jobs/useJobs.tsx` (expose `closedQuiet`, default `'last_contact'`, from
  `getSettings()` alongside the time zone)
- Modify: `src/web/pages/Pipeline.tsx` (`QuietBadge` takes the mode)
- Test: `src/web/pages/Pipeline.test.tsx`

**Interfaces:** Consumes `ClosedQuiet` (Task 2) and `JobListItem.closedOn` (Task 3).

- [ ] **Step 1: Write the failing tests** (Show closed on, the Rejected group expanded):
  - default settings, a Rejected job with `daysQuiet: 30` → "30d quiet", no `data-tone`.
  - settings `pipeline.closedQuiet: 'closed'`, `closedOn: '2026-10-30'`, today 2026-11-09 (fake
    timers or a `daysQuiet`-independent check) → "closed 10d ago", title "Closed Oct 30, 2026".
  - `'off'` → no badge on the closed row; an open job still shows its badge.
- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement**: the days since `closedOn` use the same day maths as the server
  (`daysBetween` with today in the user's time zone); open jobs keep today's behaviour.
- [ ] **Step 4: Run** → pass.
- [ ] **Step 5: Commit** `feat: show closed jobs' quiet days per the setting`.

### Task 5: Docs, full checks, PR

- [ ] **Step 1:** If a page in `docs/` lists the built-in statuses or the Settings → Statuses
  controls, add Ghosted and the new choice there.
- [ ] **Step 2: Run** `pnpm check && pnpm typecheck && TZ=UTC pnpm test && pnpm build` → all pass.
- [ ] **Step 3:** Push `feat/ghosted-status` and open a PR from the template.
