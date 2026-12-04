[← Docs](../README.md)

# NY DOL work search log

The app keeps the New York Department of Labor weekly work search record (form WS 5, version 11/26). Nothing becomes a log entry until you confirm it.

## Turn it on or off

DOL tracking is optional. A new install starts with it off. An install that already had DOL activity was switched on by the upgrade.

Turn it on or off in **Settings → DOL**, with **Track NY DOL work search**. While it's off, nothing DOL is recorded or shown:

- the DOL page and its phone tab (Contacts takes the tab's place on phones)
- the Today ring and the Analytics DOL tiles and CSV columns
- the DOL step in thread review, and the DOL wording on Applied, contacts and the delete dialog
- the DOL item in the wrap-up, Ask's DOL lookup, the weekly shortfall push and the Gmail audit

Your data is kept as it was: logged entries, uploaded proof files, and the stored NYS ID or SSN digits. **Time zone** stays in Settings → DOL and applies to the whole app. Weeks always run Monday to Sunday, as NY DOL's certification weeks do.

Turn it back on and everything shows as it was. Activity from the off period isn't there, but the Gmail audit can rebuild past weeks from your email. Jobs you marked applied while it was off stay applied; only deleting an application's DOL entry reopens it.

## Using it

- **Certify** shows what to enter in the weekly certification in Unemployment Services (NY DOL's system since November 2026), for the Monday–Sunday week up to and including the Sunday you file, as the site asks. From a week's Sunday on, that week is the one to certify; earlier in the week, **Certify last week** goes to the week before and opens it.
  - First the **number of work search activities**, with **Copy**.
  - If you moved a job from Offer to Withdrawn that week, it reminds you to answer **I refused a job offer** on the weekly questions.
  - Then each activity: the **Type of Activity** and **Activity Description** to pick, then every field in the site's order and words. Typed fields have **Copy**; dropdowns show the choice to pick. Employer name and address are one box, as on the site.
  - Typed text is plain letters, numbers and spaces, as it requires: "M and T Bank", not "M&T Bank".
- A week counts as met only when its activities aren't all on the same day, as the form says. Three on Monday shows "All 3 activities this week are on one day": log one more on another day.
- Each entry has a **Kind of activity**, one of the form's sections: Applied or sent a resume, Interviewed, or Other employer contact; or, for other activities, Career center, Job fair, Agency, Searched for jobs, or Job test. A new entry picks a likely one (an interview round is Interviewed, an application is Applied) and you can change it.
- Other activities ask what the site asks: a career center's name and **Resources used** (with an explanation for Other); a job fair's name, location and whether you applied there; an agency's name; a search's description; a test's type, what you did (registered, applied or took it) and its name.
- Work you did isn't a work search activity, so it isn't logged here. But as the WS5 says, work reported on your weekly certification counts as one activity toward the week's three, however many hours or days. If you answered Yes to "Did you work", turn on **I reported work this week** on the DOL page: the week then counts one more, with no log entry and no WS5 row, and Certify's number includes it. Work has no day of its own, so your job search activities still need at least two different days.
- Method and result print as the form's choices: Zoom, Google Meet and Teams are "Virtual Meeting", Web site is "Company Website", "Rejected" is "Not Hired". A result that matches none is "Other" with your text.
- The site only offers In Person, Phone and Virtual Meeting, and won't take the method blank.
  - An **Interviewed** entry can only be In person, Phone, Zoom, Google Meet or Microsoft Teams: an interview took place one of those ways. A phone screen starts as Phone (or its video service, if Where links to one); other rounds with no link start blank, and you pick when you log them.
  - For **Other employer contact**, Certify picks the closest for the rest and says so: email, web site and social media show "Virtual Meeting (closest to Email)", mail and fax "Phone".
  - "Other" isn't a method. An entry without one that fits shows **Method needed: edit this entry** in Certify.

- Suggestions come from interview rounds, from email you send to a contact on an open job, and from your reviews on **Review**. Nothing new is suggested for a job in an end status until it's reopened.
- An email with your resume attached is suggested as **Applied or sent a resume** ("Waiting for response"); other emails are **Other employer contact**.
- Each day you save or dismiss matches on Review, one **Searched for jobs** entry is suggested, naming the leads you saved ("…reviewed 14 job matches and saved 2 to apply to: Designer at Acme; …"). The form counts using online job matching systems to search for jobs, but not browsing alone. It updates as you review, goes away if you undo them all, and doesn't come back on a day you marked **Not applicable**. The app's own background checks and alert emails are never activities: only your review is.
- The log keeps one entry per employer per day.
- A received email never counts as your activity.
- The DOL page exports the filled-in WS5 PDF, a CSV and an audit packet. The WS5 prints your first and last name from Profile → Contact details, and the ID from Settings → DOL.
- **DOL → Audit** checks every week since 2026-09-14 against the 3-activity requirement.

## The weekly log

- An email to an employer that already has an entry that day adds a short note to that day's suggestion's Result ("Interview; thank-you sent", "follow-up email"). A logged entry is left exactly as you have it.
- Emails to the same employer on different days of one week make one suggestion on the latest day, with a line such as "3 emails this week".
- While the week is short of its count, employers with nothing logged that week come first, under "2 more needed this week".
- A save fails for a date in the future or a suggestion already logged (or its interview cancelled).
- **Log it** and **Not applicable** fold the suggestion away at once; it comes back with a note if that can't be saved. An entry you log, add or edit flashes green in the log once it's saved, and the form's button says **Saving…** (or **Logging…**) while it saves.
- **Delete** on an entry folds it away at once, and brings it back with the reason (such as proof still attached) if it can't be deleted.

<details>
<summary><b>Employer contact entries</b></summary>

- **From a job** fills Employer and Position.
- Employer, Position and Person contacted suggest from your jobs and contacts, that employer's first. Picking a person fills Contact info with their email, phone or LinkedIn.
- A later pick replaces what an earlier pick filled, but never what you typed. Every field stays free text.
- Method offers In person, Phone, Email, Web site, Zoom, Google Meet, Microsoft Teams, Fax, Mail and Social media; an interview only the first two and the video services. The form and Certify use the form's own choices for them (see above).
- **Employer address** is optional: the form asks for the employer's name and address, and Unemployment Services accepts the name alone.
- **Result** suggests the form's choices; you can still type your own.
- An entry suggested for an interview round takes its method from the round's **Where**: Zoom, Google Meet or Microsoft Teams for one of their links, In person for on site, Phone for a phone screen, and blank otherwise, for you to pick.
- **Paste a thread** DOL rows work the same way, without From a job.

</details>

<details>
<summary><b>Export and settings</b></summary>

- The CSV's `logged_at` is when you logged the row, in your DOL time zone with its offset (like `2026-11-17T21:00:00-05:00`).
- The audit packet covers up to 400 days, both ends counted.
- **Settings → DOL** holds your details, including optional **Laid off on** (when your layoff began). Analytics uses it for "Since layoff", reaching back at most two years.

</details>

## DOL audit

<details>
<summary><b>How the audit works</b></summary>

- Weeks run Monday to Sunday. The first week is Mon 2026-09-14 to Sun 2026-09-20. A saved setting still on the old 2026-09-01 default moves to 2026-09-14.
- The back-scan reads your sent mail and hiring-system mail since the start, first by code filter, then with the `audit_scan` AI task. That's Ollama by default, so nothing leaves your machine unless you change it in **Settings → AI**.
- Hiring-system mail is kept only when its subject is an application confirmation or about an interview. A message the AI found isn't an activity isn't read again on a rescan.
- **Add to log** uses the date on the card, which you can edit. Check it: a wrong date on a DOL row matters.
- **Add all** logs only candidates whose employer is a known company and whose date can be logged (an interview dated today waits until tomorrow). Its count says how many. The rest stay open to check one by one.
- Nothing becomes a DOL row without you adding it.

</details>
