[← Docs](../README.md)

# Calendar

The app keeps interview rounds in Google Calendar and follows recruiters' invites. Connecting Google is covered in [Google setup](../google.md).

- Each round gets its own event, or is linked to a recruiter's invite within 2 hours of its time.
- An invite that arrives after the app's event links the round (taking its time) and deletes the app's event, so you don't see it twice.
- An upcoming invite with no round asks **Add round on {date}?** on Today. Nothing changes until you answer.
- Answering folds the question away at once; it comes back with a note if the answer can't be saved.
- Deleting an upcoming round's event in Calendar cancels the round at the next sync.
- A failed push is retried up to three runs in a row; edit the round to retry after that.

<details>
<summary><b>Badges and finding invites</b></summary>

- **Badges** (job page → Interviews): `Added` (the app's event), `Linked` (a recruiter's invite), `Adding to calendar…`, `Couldn't add to calendar`, `Not in calendar`. None without Google connected.
- **Finding an invite:** from a contact on the job, then anyone at the company's website domain, then one naming the company. Only someone else's event counts, so your own prep block is never taken.

</details>

<details>
<summary><b>Questions on Today</b></summary>

- **Add round on {date}?** shows for an invite tied to exactly one open job. **No** isn't asked again. If that job has an email round waiting for a time, the invite fills it in (you confirm on the email card).
- Declining a linked invite asks **Was Round n cancelled?**
- A question whose time passed, or whose round you changed, goes away.
- Being removed from an invite counts as the event being deleted.

</details>

<details>
<summary><b>Deleted events and failures</b></summary>

- A cancelled round shows "Removed from Google Calendar on" its date; setting another outcome removes it. Job notes are left alone. A round already past is only unlinked.
- Editing the round or switching calendars gives three fresh tries. Earlier work in a failed run stays saved. Google refusing the account isn't counted against a round.

</details>
