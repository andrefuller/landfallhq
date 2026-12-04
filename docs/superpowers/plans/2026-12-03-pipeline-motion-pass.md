# Pipeline UI/UX pass Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pipeline responds to a status move at once, confirms it with a pulse, grows and wipes its
groups, blur-crossfades changing labels, and has fewer, bigger, better-ordered controls.

**Architecture:** All in the web app. `Pipeline.tsx` keeps an optimistic status override per job
and a short-lived pulse marker; a small `BlurSwap` component crossfades text/icons; a `GroupBody`
component grows, wipes and shrinks a group's rows. `StatusMenu` orders its items and gets a bigger
button. No server change.

**Tech Stack:** React, TypeScript, `motion` (`m.*`, `domAnimation`, no `AnimatePresence`, no layout
animations), Tailwind 4, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-03-pipeline-motion-pass-design.md`

## Global Constraints

- Every animation is skipped when `useReducedMotion()` is true: the end state shows at once.
- Timings (one module, `src/web/lib/motion-timing.ts`): `GROW_MS = 200`, `SWAP_MS = 150`,
  `PULSE_MS = 600`. Movement never exceeds 250 ms; the pulse is a colour fade only.
- Pulse colour is `--ok`. Touch targets stay `min-h-11` / `h-11` on phones.
- Tests can't rely on motion finishing (tests render without `LazyMotion`): anything that must leave
  the DOM after an animation is removed by a timeout of the named duration, never by an animation
  callback. Tests assert data attributes and DOM, not animation.
- Offer and Accepted moments, Today's Withdraw and the job page layout are unchanged. Offer and
  Accepted moves get no pulse and no "moved to" announcement.
- The open job's page shares `StatusMenu` and `setStatus`: order, crossfade and optimistic move
  apply there; it gets no pulse and keeps its button size (the row passes the bigger size in).
- Before a PR: `pnpm check && pnpm typecheck && TZ=UTC pnpm test && pnpm build`. Tests use made-up
  companies and people.

## Review Focus

1. A move whose save fails puts the row back in its old group with "Couldn't move {title}. Try
   again." and no pulse. Test in Task 1.
2. A background `/api/jobs` answer that left before the move doesn't snap the row back while the
   save is in flight. Test in Task 1.
3. Two quick moves of two different jobs each land and each pulse; one failing doesn't undo the
   other. Test in Task 1.
4. Collapsing a group removes its rows (after `GROW_MS`), and Expand all / Collapse all act at once
   with no animation. Test in Task 3.
5. A move into an end status with Show closed off: the row leaves, nothing pulses, the move is still
   announced. Test in Task 2.

---

### Task 1: Optimistic status moves

**Files:**
- Modify: `src/web/pages/Pipeline.tsx` (`setStatus`, `choose`, the rendered job list)
- Test: `src/web/pages/Pipeline.test.tsx`

**Interfaces:** Produces in `Pipeline`: `placed: ReadonlyMap<number, StatusRow>` (optimistic
overrides) and `shownJobs` (jobs with overrides applied), used for grouping, counts and the open
job's status button. Produces a callback `onMoved(job, status)` hook point that Task 2 fills.

- [ ] **Step 1: Write the failing tests** (use a fetch mock whose `/status` POST is held on a
  promise the test resolves or rejects):
  - "a move shows in its new group before the save answers": choose Recruiter Screen for an Applied
    job → while the POST is pending, the row is inside the Recruiter Screen group and its status
    button reads "Recruiter Screen" (disabled).
  - "a failed move goes back": POST answers 500 → row back in Applied, alert "Couldn't move {title}.
    Try again."
  - "a list answer from before the move doesn't undo it": start a refresh (Add job saved), choose a
    status, let the stale `/api/jobs` answer (old status) land first → row stays in the new group
    until the move's own refresh.
  - "two jobs moved at once each land; one failing leaves the other moved".
  - "Rejected moves only after Mark rejected": after choosing Rejected, the row is still in its
    group until the dialog's button is pressed.
  - Existing "the status button is busy while a move is in flight" and Applied/Offer/Accepted tests
    keep passing (those still wait and show "Moving…").
- [ ] **Step 2: Run** `TZ=UTC pnpm vitest run src/web/pages/Pipeline.test.tsx` → new tests fail.
- [ ] **Step 3: Implement.** `placed` state; `setStatus` puts the override before the POST for any
  status whose role is not `applied`, `offer` or `accepted`, keeps `busy` on, and removes the
  override after the refresh that follows success, or at once on failure. `rejected` reaches
  `setStatus` only from the dialog, as now. Grouping, `closed` count and `jobStatus` read
  `shownJobs`.
- [ ] **Step 4: Run** → pass.
- [ ] **Step 5: Commit** `feat: move a job in the pipeline before the save answers`.

### Task 2: Pulse and announce on success

**Files:**
- Modify: `src/web/pages/Pipeline.tsx`, `src/web/features/jobs/JobForm.tsx`
  (`onSaved: (jobId: number) => void`, from the `201` body's `id`), `src/web/styles.css`
  (`--animate-pulse-ok` keyframes: an `--ok` tinted background/ring fading to none over 600 ms)
- Create: `src/web/lib/motion-timing.ts` (`GROW_MS`, `SWAP_MS`, `PULSE_MS`)
- Test: `src/web/pages/Pipeline.test.tsx`

**Interfaces:** Consumes Task 1's success path. Produces `pulse: { jobId: number; n: number } | null`
in `Pipeline`, passed to `JobRowItem` as `pulsing: boolean` (memo-safe) and to group headers.

- [ ] **Step 1: Write the failing tests:**
  - "a confirmed move pulses the row": after the POST and refresh answer, the row's `li` has
    `data-pulse="ok"`; after `PULSE_MS` (fake timers or `waitFor`) it is gone.
  - "a move into a collapsed group pulses its header": header button has `data-pulse="ok"`.
  - "a move into a hidden end group pulses nothing and is announced": the Announcer says
    "{title} moved to Rejected".
  - "a failed move doesn't pulse".
  - "an added job pulses where it lands": Add job saved (POST returns `{ id: 9 }`, next list has job
    9 in Saved, collapsed) → Saved header has `data-pulse="ok"`.
- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.** Announce every confirmed move with `useAnnounce`. Set the pulse after
  the refresh; clear it with a `PULSE_MS` timeout (a new pulse replaces the last). The `li` /
  header gets `data-pulse="ok"` and `motion-safe:animate-pulse-ok`. Reduce Motion: the attribute is
  still set (it is the success marker), the CSS animation is not run.
- [ ] **Step 4: Run** → pass.
- [ ] **Step 5: Commit** `feat: pulse a job's row when its move is saved`.

### Task 3: Groups grow and wipe; one Expand/Collapse toggle

**Files:**
- Modify: `src/web/pages/Pipeline.tsx` (a `GroupBody` component in the same file; the header
  chevron; the controls row)
- Test: `src/web/pages/Pipeline.test.tsx`

**Interfaces:** Consumes `GROW_MS`. `GroupBody({ open, animate, children })` renders its `ul` while
open and for `GROW_MS` after closing.

- [ ] **Step 1: Write the failing tests:**
  - "one toggle: Collapse all while any group is open, else Expand all": only one of the two
    buttons exists; pressing it flips its label and every on-screen group.
  - "collapsing a group removes its rows after the shrink" (`waitFor` rows gone).
  - "Expand all and Collapse all don't animate": the groups' bodies have `data-animate="false"`
    after a bulk toggle, `"true"` after a single header tap.
  - "the toggle sits on the Show closed line": they share a parent.
  - Update the existing Expand/Collapse tests to the single toggle and to `waitFor` removal.
- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.** `GroupBody` is an `m.div` animating `height` 0 → `auto` and
  `clipPath` `inset(0 0 100% 0)` → `inset(0 0 0% 0)` over `GROW_MS` ease-out, and back when
  closing (then unmounted by a `GROW_MS` timeout). `initial={false}` when not animating or Reduce
  Motion. The chevron is one `ChevronRightIcon` rotated 90° when open (`transition-transform`,
  `motion-reduce:transition-none`). The toggle (ghost button, muted text) joins the Show closed
  `label` row, `justify-between`; its icon uses `BlurSwap` from Task 4 (if Task 4 isn't in yet,
  swap the icon plainly and wire `BlurSwap` in Task 4).
- [ ] **Step 4: Run** → pass.
- [ ] **Step 5: Commit** `feat: grow pipeline groups open and merge Expand and Collapse`.

### Task 4: Status menu order, bigger button, blur crossfade

**Files:**
- Create: `src/web/components/blur-swap.tsx`
- Modify: `src/web/features/jobs/StatusMenu.tsx`, `src/web/pages/Pipeline.tsx` (toggle icon)
- Test: `src/web/components/blur-swap.test.tsx`, `src/web/pages/Pipeline.test.tsx`

**Interfaces:** `BlurSwap({ swapKey: string, children: ReactNode })`: when `swapKey` changes, the
old children stay for `SWAP_MS` (`aria-hidden`, fading to opacity 0 and `blur(4px)`) in the same
grid cell as the new ones (fading in from blur); with Reduce Motion it swaps at once.

- [ ] **Step 1: Write the failing tests:**
  - `blur-swap`: after a key change both are in the DOM, the old one `aria-hidden`; after `SWAP_MS`
    only the new one; with Reduce Motion (mock `matchMedia` for `reduce`) only the new one at once.
  - Pipeline, status menu for a Saved job: items in order Applied, Recruiter Screen, separator,
    Rejected (likely next = the first visible open status after the current by position, then the
    other open statuses by position, then a `separator` role, then end statuses). For a job in an
    end status: open statuses, separator, the other end statuses.
  - From Offer (next by position is Accepted, an end status): open statuses in order, separator,
    end statuses; no item is promoted.
  - A row's status button has `h-11` with no `md:h-9`, and `min-w-36`; the job page's keeps
    `h-11 md:h-9` (`StatusMenu` gains `size?: 'row' | 'default'`).
- [ ] **Step 2: Run** → fail.
- [ ] **Step 3: Implement.** `StatusMenu` wraps its label content in `BlurSwap` keyed by
  `pending ? 'moving' : job.status.label`; uses `DropdownMenuSeparator` only when both sides have
  items. Pipeline's toggle icon uses `BlurSwap` keyed by its state.
- [ ] **Step 4: Run** → pass.
- [ ] **Step 5: Commit** `feat: order the status menu and crossfade its label`.

### Task 5: Stage the focus, docs, checks, PR

- [ ] **Step 1:** Muted styling: the Show closed switch label and the toggle use
  `text-muted-foreground`; Add job stays the only filled button. Test: the toggle has the ghost
  variant and muted text (class check), Add job is the only default-variant button on the list.
- [ ] **Step 2:** `docs/guide/pipeline.md`: a line that a move shows at once and goes back if it
  can't be saved, and that one button expands or collapses every group.
- [ ] **Step 3: Run** `pnpm check && pnpm typecheck && TZ=UTC pnpm test && pnpm build` → all pass.
- [ ] **Step 4:** Push `feat/pipeline-motion` and open a PR from the template.
