[← Docs](../README.md)

# Matches and watched boards

New roles from your job alerts and the company boards you watch, ranked by quick fit.

- **Save** a match to Look at later, **Open** it there to create the job, or **Dismiss** it.
- **Save** and **Dismiss** fold the match away at once; it comes back with a note if the change can't be saved. A saved match flashes green as it lands in Look at later, and so does one brought back by **Undo**.
- Watched boards are Greenhouse, Lever or Ashby boards, checked daily and on **Check now**.
- A board role is listed only if its title has every word of a target title, plus its level word.
- The app warns instead of adding a duplicate.

## The Matches page

Sections: **Look at later**, **From companies you watch**, **From your alerts** and **Earlier**, in quick-fit order with roles outside your places last.

- The search box takes board, company and title chips (up to 25 of each) or plain text. It filters every section.
- Long sections load 100 rows at a time.
- On a phone, swipe right to save, left to dismiss; **Undo** shows for 5 seconds.

<details>
<summary><b>Scores and listing rules</b></summary>

- Score breakdown: title 55, location 20, level 15, company in your pipeline 10.
- Remote counts only when open to the US. No location, or several, reads `Location unknown`.
- Level words: Staff, Senior, Principal, Lead (`Sr` is Senior). `Staff Engineer` lists `Staff Backend Engineer` but not `Senior Engineer` or `Staff Accountant`. Boards that never use level words are matched without one.
- Past role titles don't widen it. With no target titles, any title that scores is listed.
- Support Engineer and Developer Relations Engineer roles are never listed.

</details>

<details>
<summary><b>Look at later and pausing</b></summary>

- **Open** runs the AI read. A posting already in your pipeline asks first (**Open existing** or **Save anyway**). Changing the job's link keeps the match in the list.
- **Pausing new matches** (after an offer): alerts wait unread in Gmail and boards aren't checked. Outreach, replies and drafts keep running. After **Resume**, the next mail check reads every waiting alert.

</details>

## Settings → Matches

- **Quick fit:** target titles, locations and **Remote roles count**. Saving rescores at once; board listing changes apply at the next check.
- **Watched boards:** paste a board link (not a custom careers page) and press **Add**.

<details>
<summary><b>Boards</b></summary>

- Read once a day and on **Check now**. Only `boards-api.greenhouse.io`, `api.lever.co` and `api.ashbyhq.com` are called, over https with no cookies.
- At most 24 MB is read per feed; bigger is refused.
- A board that can't be read shows when it failed; its matches stay and others still run.
- A role that leaves is removed if new, marked `No longer on the board` in Look at later, or stays dismissed. If it comes back, it keeps its state.

</details>

## Duplicate warnings

<details>
<summary><b>Where the app warns</b></summary>

A match you already have, a pasted job, a known contact (a new address is added to them), an invite already an interview, and an audit candidate already in the DOL log. The same role from a board and an alert is one match. **Open existing** links each copy to its own job.

</details>
