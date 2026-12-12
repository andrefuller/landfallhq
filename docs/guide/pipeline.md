[← Docs](../README.md)

# Pipeline, jobs and contacts

The pipeline is the list of every job you track, grouped by status. Each job opens as its own page. On the left are the job's emails waiting for your OK (**From your email**), above its tabs: Job, People, Activity, Interviews and Tasks. On the right is what to do next: status, the fit, the application (when you applied, how, and the versions you sent), your notes, and **Tailor & more**: **Tailor**, **Update from text or PDF**, **Paste a thread** and **Delete job**. **Tailor & more** starts open and folds from its heading. To log a call or email yourself, use the **Activity** tab. **← Pipeline** goes back to the list.

On a screen narrower than 1280px, the status, pay and **Apply** sit under the job title, and the right-hand column becomes a **Summary** tab, first in the row: the fit, the application, your notes, and **Tailor & more**. Each section opens and closes from its heading, and all start open; a closed one has a line saying what's inside. On the **Job** tab the company's website, size and industry are always shown. The fit's **See all requirements** opens the **Job** tab.

On the **Job** tab, requirements list what's missing and what's partly met first. Press **Edit** to remove a line or add one; **Done** puts the list back.

Opening a job from the list (or going Forward to it in the browser) grows its row into the job's page once the job has loaded (or after a second, if it's slow), and **← Pipeline** or the browser's Back button shrinks the page back into the row. The job's title takes focus when it opens, and its row when you come back. With Reduce Motion on, or in a browser without view transitions, the page just switches.

- Jobs are sorted by last real contact, most recent first: the latest logged call, email, message or meeting (not a note), the application date, or an interview that has happened. With none, the job counts from the day it was added. Today's quiet list uses the same rule.
- Jobs in end statuses (Rejected, Withdrawn, Ghosted, Accepted) are hidden until you turn on **Show closed (n)**.
- A closed job's row shows how long it has been quiet, counted from the last contact. **Closed jobs show** in **Settings → Statuses** can count from the day it closed instead ("closed 12d ago"), or show nothing.
- Search with status, company, person and title chips, or plain text. Chips of one kind widen the list; different kinds narrow it.
- Changing a job's status moves its row at once and flashes it green once the change is saved. If it can't be saved, the row goes back and says so. Moves to Applied, Offer and Accepted wait for the save, and Rejected asks first.
- The status menu puts the likely next status first, then the other open statuses, then the end statuses below a line.
- One button by **Show closed** collapses every group, or expands them all when none is open.
- Interview rounds are numbered by date and shown in the Settings time zone, whatever zone the phone is in.
- A new phone screen moves a job to Recruiter Screen (or Interviewing when that's hidden), forward only. Marking the last pending round Rejected asks before moving the job.
- Deleting a job can't be undone. To keep its history, change its status instead.

<details>
<summary><b>Interview rounds</b></summary>

- **Edit** changes type, time, length, place, people and prep notes. The next round to come is tagged **Next**.
- A round linked to a recruiter's calendar invite keeps the invite's time. Move it in Calendar and the app follows.
- Moving a job to an end status dismisses its waiting email cards and cancels its upcoming rounds, removing the Calendar events the app made. Moving it back restores those rounds, unless you changed one since.
- **Who**: typing suggests contacts; **Add** puts one on the round. A new name becomes a contact with the job's company once the round saves, and joins the job's People as Interviewer (people already on the job keep their role). A name on an older round that matches no contact stays as text.

</details>

<details>
<summary><b>Job page and tasks</b></summary>

- On the **People** tab, change each person's role (Recruiter, Hiring manager, Interviewer, Other). A thank-you draft goes to the Interviewer first. A new role shows at once and the row flashes green once it's saved; **Unlink** takes the row away at once. Either comes back with a note if it can't be saved. Someone you **Link** flashes as they appear.
- On the **Activity** tab, an email from Gmail lists its attachments by file name (or says **No attachments**), so you can see whether your resume went with it. Emails the app read before it kept attachments are checked again in the background, a few with each mail check. One deleted from Gmail since says **Deleted from Gmail**: what went with it can't be known any more.
- **Delete** on an Activity entry (an email, call, meeting or note) removes it after you confirm: it folds away at once, and comes back with a note if it can't be deleted. **Undo** on something the app did from an email folds it away the same way. It can't be undone, so what it said is written to the audit log. An entry logged for DOL can't be deleted here: delete its DOL row first. The email itself stays in Gmail.
- What you type on a tab is kept when you switch tabs, until you go back to the list.
- Each task's ⋯ menu has **Edit** (an empty due date takes it off Today), **Move to…** (to another job or person) and **Delete** (asks first).
- Ticking a task shows it done at once, and the row flashes green once it's saved; if it can't be saved, the tick comes off and says so. A deleted or moved task folds away at once (a delete that fails brings it back), and an edited or new task flashes once it's saved.
- The job's and contacts' **Save** buttons say **Saving…** while they save, and **Saved** flashes green when it lands. **Log activity** says **Logging…** the same way.

</details>

<details>
<summary><b>Update a job from a message or PDF</b></summary>

- On the job page, **Tailor & more** in the Actions column (on the Summary tab, on a narrower screen) has **Update from text or PDF**. Paste a recruiter's message, or **Choose a PDF** (up to 10 MB), then **Read it**.
- The review lists each change as old → new, all ticked: Title, Location, Work mode, How to apply and Salary range. Untick anything, then **Save n changes**.
- Must-haves and nice-to-haves only gain new items ("+ …"); nothing you have is removed.
- An empty description is filled in. Otherwise the recruiter's details are added under a dated heading such as "From the recruiter (Nov 23):" and never replace what is there.
- Reading the same message again shows "Nothing new". A warning appears when the message looks like a different job.
- Company, website, source links and notes are never changed.
- A scanned PDF with no text can't be read; paste the text instead.
- Saving merges with the job as it is at that moment.
- In the paste box, when a pasted posting matches a job you track, **Update this job** sits beside **Open existing** and opens that job with the dialog already reading what you pasted.
- A pasted thread that names a company you track but no role (a rejection may not name one) goes on that company's only job, or the review asks **Which job is this about?** when there are several. Calls and emails are never saved on no job and no contact.

</details>

## Contacts

- Search with person, company and role chips, or plain text (name, company, title, email, linked job titles).
- People whose jobs are all closed are hidden until you turn on **Show people from closed jobs (n)**.
- **Add contact** suggests fixes for common email typos (gmial.com, .con) and refuses addresses that aren't emails.
- A contact you added or changed flashes green in the list when you close their panel, so you can see where they landed.
- A contact's panel slides in from the side, and back out when it closes. The browser's Back button closes it and Forward reopens it; when it closes, focus goes back to their row.

<details>
<summary><b>Merge and delete contacts</b></summary>

- **Merge into…** is for duplicates. Pick the one to keep; its job links, calls, emails, tasks, mail and drafts move to it, then the duplicate is deleted. Where both are on a job, the kept one's role stays. Missing details are filled in, and both sets of notes are kept.
- **Delete contact** takes the contact off its jobs and leaves its calls, emails and tasks with no contact. DOL entries keep their text.

</details>

<details>
<summary><b>Deleting jobs and rounds</b></summary>

**Delete job** (in **Tailor & more**, in the job page's right column or on the Summary tab on a narrower screen) shows what goes first.

- **Goes:** interviews, Calendar events and Gmail drafts the app made, applications, tailored documents and PDFs, in-app drafts, and unconfirmed DOL suggestions.
- **Stays, unlinked:** contacts, their emails and calls, tasks, mail and logged DOL entries.
- To keep the history, move the job to Withdrawn or Rejected and hide that status in **Settings → Statuses**.

In **Settings → Statuses**, a move, rename, **Hidden** or **End state** shows at once and the status flashes green once it's saved; a change that can't be saved goes back with a note. **Delete** takes a status away at once and brings it back with the reason (such as jobs still in it) if it can't go.

**Delete** on a round removes it with its prep notes and brief, its app-made Calendar event and its unconfirmed DOL suggestions. A recruiter's invite and logged DOL entries stay; other rounds are renumbered. To keep it, set it to Cancelled instead.

</details>

<details>
<summary><b>On a phone</b></summary>

- **landfallHQ** in the header goes to Today. **☰** opens Contacts, Offers, Analytics, Profile and Settings.
- The tab bar holds Today, Review, **+** (add a job), Pipeline and DOL (when DOL tracking is on; otherwise Contacts).
- Wide tables, such as the DOL log (when DOL tracking is on), scroll sideways inside their own box.

</details>
