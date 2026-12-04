# Pipeline UI/UX pass

Date: 2026-12-03. Size: a project (one page, several parts).

## Intent

Pipeline is the screen used every day. Today a status move waits on the save and a reload of every
job, nothing confirms it landed, groups pop open, and every control on the page has the same weight.
This pass applies a list of UI/UX principles to Pipeline first: respond in under 400 ms, confirm
success with a pulse, grow elements instead of swapping them, reveal with a wipe, crossfade icons
with blur, stage the focus, follow Fitts's and Hick's laws, and animate less the more often a thing
is used. Other pages come later, one at a time.

## Goals

- A status move shows in the list at once, and the row pulses when the save is confirmed.
- Groups open and close by growing and shrinking, their rows revealed with a top-down wipe.
- Fewer, better-placed controls: one Expand/Collapse toggle, a status menu ordered by what is likely
  next, a bigger status button on desktop.
- The page's loud things are Add job and the amber "quiet" badges; the rest is quieter.

## Non-goals

- Opening a job by growing its row into the job page (approach B). A later pass.
- Other pages, Today's Withdraw button, the job page's own layout.
- The Offer and Accepted moments (Flag raised, Landfall) keep their timing and look.
- Rubber band past the edge: Pipeline has no edge of its own (it is one page that scrolls), phone
  browsers already rubber-band, and building it on desktop would mean taking over scrolling.

## Anti-goals

- Anything that makes a frequent action slower or makes the eye wait: no motion on the move itself
  longer than about 250 ms, nothing that loops, nothing that blocks input.
- A row that says it moved when the save failed, with no way to tell.
- Motion with Reduce Motion on.

## Constraints

- Use what the app has: `motion` (`m.*` under the existing `LazyMotion` with `domAnimation`, so no
  layout animations), Tailwind 4, the colour tokens in `src/web/styles.css` (`--ok` for success).
- `useReducedMotion()` gates every animation, as the moments do: with it on, the end state shows at
  once.
- Rows stay memoized and the list stays fast with many jobs (`below-fold` rows untouched).
- Touch targets stay at least 44 px (`min-h-11`) on phones.

## Approaches

- **A. In-place pass (picked).** Every principle above on the list itself, with the motion library
  the app already loads. About a day with tests; moments untouched.
- **B. A plus the row growing into the job page.** The strongest "expand the same element", but it
  needs layout animations (the larger `domMax` feature set) and careful handling of Back. Twice the
  work; left for a second pass once A has settled.

## Design

### Status moves respond at once (Doherty)

- Picking a status moves the row to its new group immediately (optimistic), then saves. The status
  button shows the new status, not "Moving…"; it stays disabled until the save answers.
- On success the list refreshes in the background as now, and the row pulses (below).
- On failure the row goes back to its old group and the existing message shows: "Couldn't move
  {title}. Try again."
- **Rejected** moves only after **Mark rejected** is confirmed in its dialog.
- **Applied** is not moved optimistically: the server may answer that the Applied dialog is needed,
  so it keeps today's wait ("Moving…"), and moves after that answer or the dialog's save.
- **Offer** and **Accepted** keep today's wait too: their moments start from the old status and need
  the server's answer (the status event id), so moving early would show the end state before the
  moment plays. (Builder may revisit if it can be done without the moment showing out of order.)
- A background `/api/jobs` answer that started before the move must not overwrite it (`useJobs`
  already drops older answers; the optimistic change counts as newer).

### Pulse on success

- When a move's save succeeds, the moved row flashes once: a green (`--ok`) tint or ring that fades
  out over about 600 ms. It does not move or resize anything.
- If the row is not on screen (its group is collapsed), the group's header count pulses instead. If
  the group itself is hidden (an end status with Show closed off), nothing pulses; the screen reader
  hears it either way.
- Each confirmed move is announced in the existing polite live region (`useAnnounce`):
  "{title} moved to {status}".
- A job added with **Add job** pulses the same way where it lands (usually the collapsed Saved
  group's header).

### Groups grow and wipe (expand the same element, mask reveal)

- Opening a group grows its body from 0 to its height while the rows are revealed by a top-down
  wipe (a `clip-path` inset). Closing shrinks it back. About 200 ms, ease-out.
- **Expand all / Collapse all** of many groups at once does not animate (frequency of use: a bulk
  action should just happen).
- The group chevron rotates (right to down) instead of being swapped for another icon; one icon
  turning reads better than two crossfading.

### Crossfade icons with blur

- The status button's label crossfades with a short blur (about 150 ms) when it changes: old status
  to new, and to and from "Moving…" where that still shows (Applied, Offer, Accepted).
- The Expand/Collapse toggle's icon (`ChevronsUpDown` / `ChevronsDownUp`) blur-crossfades when it
  flips.

### Stage the focus and Hick's law

- **Expand all** and **Collapse all** become one toggle: "Collapse all" while any group on screen is
  open, otherwise "Expand all".
- The toggle, the Show closed switch and their text use the muted colour; Add job stays the one
  filled button. The amber quiet badge stays the only coloured badge in a row.
- The status menu lists the likely next status first (the open status right after the current one
  by position), then the other open statuses in order, then a divider, then the end statuses.
  The current status stays out of the list, as now.

### Fitts's law

- The status button is `h-11` on desktop too (today `md:h-9`), with a minimum width so it is not a
  small target at the far right of a wide row.
- The Expand/Collapse toggle sits on the same line as Show closed, directly above the groups it acts
  on, instead of on a line of its own.

### Frequency of use

- Everything here happens many times a day, so movement stays at or under about 250 ms and the pulse
  is a colour fade, not motion. The only longer animations on the page stay the rare moments.
- Reduce Motion: no growth, wipe, blur or pulse motion; the end state shows at once (the pulse can
  stay as a brief static tint or be skipped).

## Left to the builder

- How the optimistic move is held (a pending map in `Pipeline`, or a `move` helper in `useJobs`) and
  how rollback restores the row's old place.
- The exact pulse visual (tint vs. ring), easing curves and durations within the limits above.
- How the added job's id reaches the page (`JobForm`'s `onSaved` takes no argument today).
- Keeping `JobRowItem` memoized while it gains a pulse prop.
- Tests: an optimistic move shows before the save answers; a failed save puts the row back with the
  message; Rejected moves only after confirming; Applied waits; the pulse marker appears after
  success (assert a data attribute, not the animation); the menu's order and divider; the single
  toggle's label; Reduce Motion skips the animations.
- A line in `docs/guide/pipeline.md` if it describes moving a job or the Expand/Collapse buttons.

## Calls made after the builder check

- **The open job's page:** it shares `StatusMenu` and the move logic, so the menu order, the label
  crossfade and the optimistic move apply there too. The bigger desktop button is for rows only
  (passed in by the row), so the job page's layout is unchanged. The job page has no row to pulse:
  its moves are announced, not pulsed.
- **Offer and Accepted:** no pulse and no "moved to" announcement; their moments already confirm
  and announce the move.
- **Menu order when the next status isn't open:** "likely next" is the next visible status by
  position only when it is an open status. Otherwise (from Offer, or from a closed job) the menu is
  the open statuses in position order, the divider, then the end statuses in position order.
