[← Docs](../README.md)

# Moments

A few results get a short, quiet animation where they happen, drawn from the app icon. No sound, no confetti, nothing that loops.

- **An offer:** moving a job to Offer (in Pipeline, or **Mark as Offer** from an email) plays a short flag animation, then offers **Add offer details** or **Later**.
- **A cleared review queue:** emptying Review shows "All caught up" with today's reviewed, saved and dismissed counts.
- **The DOL week met:** the first time this week's requirement shows as met, the ring closes and "Requirement met" appears, with your streak of weeks.
- **Accepting an offer (Landfall):** moving a job to Accepted plays a sunrise scene, then a list to wrap up your search.
- Moments play once on each device (details below say when one replays). Tap one or press **Escape** to skip to the end. With **Reduce Motion** on, you see the end state at once.

## Wrapping up your search

After Landfall, every item starts unticked so you decide what to do and when (other interviews may need to keep going until your start date). **Wrap up** does only the ticked items. There is no Undo, but each step can be reversed by hand.

- **Withdraw from your {n} other open jobs:** moves every other job not in an end status (Saved included) to Withdrawn, as a manual move would. **Show** lets you untick jobs to leave out.
- **Pause new matches:** stops new matches until you press **Resume** on Review (see [Pausing new matches](matches.md#the-matches-page)).
- **Download this week's DOL form:** the week's WS5 PDF, same as the DOL page's Export menu.

**Not now** closes the sheet and keeps the list on Today as a "To wrap up your search" card, on every device, until every item is done or you press **Dismiss**.

<details>
<summary><b>More detail on each moment</b></summary>

- **Offer:** plays once per move to Offer on each device. Moving a job out of Offer and back plays it again.
- **Cleared queue:** only when no new matches and nothing in Look at later remain, with no search on. Counts use the DOL time zone's day. Coming back later that day shows the finished tally without the animation. A morning that starts empty just says "No new matches."
- **DOL week:** on the DOL page a strip shows the last 7 weeks of the search (a missed week is a dashed square) and "{n} weeks in a row." If the week drops below the requirement (a deleted entry) and is met again, it plays again.
- **Landfall:** plays once per accepted job on each device; opened again it shows the finished scene. Only from the status menu in Pipeline.

</details>

<details>
<summary><b>More detail on the wrap-up list</b></summary>

- Withdrawing keeps history and closes the job's follow-up and thank-you drafts. A job whose status changed since the list loaded is skipped and named; it can be withdrawn on a later **Wrap up**. The item is hidden when there are no other open jobs.
- The DOL form is marked done only once the file arrives. If it fails, a line says so, the item stays ticked, and the other items still run.
- After **Wrap up**, a line says what was done ("Withdrew 4 jobs, paused matches.").

</details>
