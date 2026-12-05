[← Docs](../README.md)

# Email (Gmail)

The app reads company replies and recruiter outreach, and writes drafts. Connecting Google is covered in [Google setup](../google.md).

- Each company reply gets a card on **Today → From your email**: what the app did (**Done for you**, each with **Undo**) and what waits for **Your OK**.
- On its own the app only links a reply to a round, fills a known person's empty email, phone or title, and adds a known person to a round.
- New people, rounds, tasks and prep tips ask first unless set to automatic. Status changes (Rejected, Offer) always ask.
- Mail from an unknown address never changes people on its own.
- **Draft thank-you** on a round writes a Gmail draft; **Attach resume** adds your approved resume PDF.
- Recruiters who write first show under **New outreach** on the Matches page. Nothing is created until you choose.
- Only mail that passes a code filter goes to AI. Deleting a job also removes the Calendar events and Gmail drafts the app made for it.

## Company replies

<details>
<summary><b>What a reply changes on its own</b></summary>

- Links the round within 2 hours of a time it gives; for "the interview" with no time, the job's only upcoming round (none if several).
- Several times to choose from: links no round and proposes one new round for you to time once agreed.
- A thank-you or follow-up links the most recent past round, never the next one. A past time matching no round links nothing.
- Fills a known person's empty details (never one already set). Adds a known person the email names to the round (and the job, as Interviewer); the sender only if the email says they interview. You are never offered as a person.
- From an unknown sender (not a contact, the company's domain or a hiring system), nobody named is added or filled in; they wait for your OK even with new people set to automatic.
- Adding a person to a round may update it in Google Calendar at the next sync.

</details>

<details>
<summary><b>Asks, repeats and activity dates</b></summary>

- A hiring system's "Thank you for applying" for a job at Saved asks **Mark as Applied on {date}** (the email's day, method Web site, with a DOL log row). **Undo** removes both.
- Nothing already on the job, or already waiting on another email's card (same time or title), is proposed again. A second ask for the same status is not added.
- A reply counts toward last activity at the email's own date. A hiring system's "application received" doesn't count.
- Only the new text is read: quoted mail is cut off (Gmail, Outlook, Apple Mail, and French, German or Spanish "wrote:" lines). Old character sets keep their accents; an HTML-only stub is read from the HTML.

</details>

<details>
<summary><b>The email card</b></summary>

- **Undo** reverses only what the app did and leaves your later changes.
- **Not this job** undoes everything the email did, removes it from the job's activity and sends it to Unmatched.
- **Your OK:** edit the items, then **Confirm N** applies the ticked ones. A new round with no time needs one first. **Not now** hides the questions; **Nothing else to do with this email** clears the card.
- **Got it** and **Nothing else to do with this email** fold the card away at once, and bring it back with a note if that can't be saved. A card flashes green when an **Undo** or **Make this automatic** lands.
- **Make this automatic** saves that preference and does the item now.
- Prep tips go to the round's notes, or the job's notes if no round.
- The same card shows on the job page, and its lines stay on the job's **Activity** tab for 7 days.
- A reply the AI fails to read three times stops retrying. An AI outage or missing or rejected API key never counts.
- Items confirmed before undo records existed can't be undone; change those by hand.

</details>

<details>
<summary><b>Unmatched replies: attach a reply to its job</b></summary>

- A company reply the mail check can't put on one job (it names no role, or the company has several) waits under **Unmatched** at the bottom of **Review**.
- **Attach to job** puts it on the job you pick, open or closed, since a rejection can be for a job you already closed. The AI then reads it like any reply. **Ignore** drops it.
- **Attach** and **Ignore** fold the reply away at once; it comes back with a note if the change can't be saved.
- Pasting the same email with **Paste a thread** (from a job's page, or the box at the top of every page) and saving it on a job does the same: the review says it's the email waiting in Unmatched, and saving takes it off the list.
- **Not this job** on an email card sends that email back to Unmatched.

</details>

<details>
<summary><b>Preferences</b></summary>

**Settings → Google → When an email arrives**: Ask first (default) or Automatic for new people, rounds, tasks and prep tips. Round links, filling empty details and adding known people are always automatic; status changes always ask.

</details>

## Thank-yous and follow-ups

<details>
<summary><b>Drafting and attaching your resume</b></summary>

- **Draft thank-you** (job page → Interviews) works once the round has started.
- Goes to the job's Interviewer, else its Recruiter. With neither, pick a contact with an email or **Add someone**.
- **They asked for** (a round field, e.g. "Send updated resume") goes into the prompt as untrusted text. The draft never claims anything other than the resume is attached.
- **Dismiss**, and answers that close a question (**I sent it**, **I deleted it**, **Delete draft**, **Keep**), fold the draft away at once; it comes back with a note if the change can't be saved. A draft flashes green when an edit, a recipient, the résumé or a finished redraft is saved.
- **Redraft** on a draft first asks **What should it say?** Your notes (what you discussed, who to thank, next steps, the tone you want) go into the prompt and stay for later redrafts; clear the box to drop them. The new draft goes through the facts check like any other, so a claim your profile doesn't back is still flagged.
- Redraft replaces the draft in Gmail with the new version; the box says so. If you edited the draft (in Gmail, or with **Edit**), Redraft revises your wording with your notes instead of starting over. Opening the box checks Gmail: if you changed the draft there, it says so, and **Use Gmail's version** brings your wording into the app without redrafting (Gmail itself is only read).
- To change the wording yourself, use **Open in Gmail**. A draft the facts check kept out of Gmail has **Edit** instead.
- **Attach resume** uses the newest resume version that is approved, has a PDF and passes the facts check. A draft already in Gmail keeps your edits; only the PDF is added or removed.
- Once sent, that version's PDF can't be made or uploaded again. The job's Activity notes **Sent resume vN** only when the email you sent actually carried it, read from its attachments: a resume you removed before sending, or an email the app can't read (gone from Gmail, or marked **I sent it**), notes nothing and ticks no task. A different resume file is noted by its name.

</details>

<details>
<summary><b>How the app knows you sent it</b></summary>

- A sent message counts if it went out after the draft, in its thread or to its recipient, with a similar subject. After you open the draft, anything you send in its thread counts.
- Sent but the draft is still in Gmail: **Delete draft** (only that draft) or **Keep**. Deleting a Gmail draft is permanent, so the app first checks the draft isn't the email you sent; if it is, nothing is deleted. Every draft the app deletes, and each Keep, is written to the audit log with what asked for it.
- Gone from Gmail with nothing sent: answer **I sent it** or **I deleted it** on Today. After a day with no sent message, it counts as deleted.
- Your own short thank-you (150 words or fewer, "thanks" or "thank you" in the subject or opening) to someone on the job within 3 days of a round is offered as that round's thank-you. Nothing closes until you answer **Yes, that was it** or **No**.
- Opening Today or a job checks your sent mail, at most once a minute.
- An email to someone on the job with your resume attached ticks one open task whose title says resume and send, email or share. No other task is ever ticked.

</details>

## New outreach

A recruiter who writes first, by LinkedIn InMail or by email from an unknown address, shows under **New outreach** at the top of the Matches page.

- **Add job** creates the job with the recruiter as a contact. **Attach** adds it to a job you have. **Dismiss** drops it.
- Each folds the card away at once, and it comes back with a note if the change can't be saved. After **Add job**, the line linking to the new job flashes green.
- Nothing is created until you choose, and Gmail is left alone.
- Later messages in the same conversation join the card. Once on a job, they attach as replies.
- Only your Dismiss drops a thread.

<details>
<summary><b>What counts and what the AI reads</b></summary>

- An InMail, or an email from an unknown sender that isn't bulk mail, no-reply or a hiring system, with recruiting words in the subject or first lines. Those words are "recruiting", "headhunter", "talent partner", "role at" and "open to new", or "opportunity", "hiring", "your profile" and "your background" next to a job word like "role", "engineer" or "salary".
- Sequencing-tool mail (Gem, Outreach, HubSpot) still counts when its **subject** has a recruiter-only word.
- The AI reads the subject and the first 2,000 characters. A field is kept only if quoted word for word, so Company can be empty.
- Messages waiting for the AI (Ollama down, or an error) are read at the next mail check.

</details>

<details>
<summary><b>Not outreach, hidden mail and look back</b></summary>

- Job mail the AI turned down is under **Not outreach** (latest 50), with **Move to outreach**. The message folds away at once and flashes green as it lands in New outreach.
- Mail not about jobs is hidden from Matches and Today; find it under **Settings → Google → Hidden mail**.
- The first check reads the last 60 days. For more, pick 60, 90, 180 or 365 days under **Look back for recruiter messages** and press **Look back**. It finds outreach only.

</details>

## Code filter before AI

Mail passes a code filter first. Only what survives goes to AI: by default Claude for replies, Ollama for alerts and the audit scan.

<details>
<summary><b>What the filter does</b></summary>

- Drops newsletters, calendar notices, your own messages, and mail not from a known company, contact, hiring system or follow-up thread.
- Drops no-reply senders, except at the domain of a company with an open job.
- Knows Greenhouse, Lever, Workday, Ashby, SmartRecruiters, iCIMS, BambooHR, Workable, Jobvite, Teamtailor, Recruitee, Breezy, JazzHR, Taleo, SuccessFactors, Pinpoint, Dover and Rippling. Their mail goes to the open job whose company it names.
- Company websites on social, job-board or hosting sites (LinkedIn, Indeed, GitHub Pages and the like) never match mail by domain.
- **Settings → Google → Background runs** shows live progress, and who the current message is from (never the subject or body).

</details>
