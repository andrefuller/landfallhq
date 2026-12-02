[← Docs](README.md)

# Google (Gmail and Calendar)

Connecting Google lets the app:

- turn job-alert emails into a daily ranked list (the Matches page, `/review`)
- list recruiters who write to you first (LinkedIn InMail or email), for you to add as jobs
- attach company replies to jobs and contacts
- write follow-up and thank-you drafts into Gmail
- show a DOL audit of every week since your audit start date
- keep interviews in Google Calendar

## Google setup (once)

Settings → Google walks through this too.

1. Create a project at [console.cloud.google.com/projectcreate](https://console.cloud.google.com/projectcreate). Every link below opens whichever project is picked in the selector at the top of the console, so check it shows the new one.
2. Enable the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) and the [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com) (**Enable** on each).
3. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview) (also in the ☰ menu, or search "Google Auth Platform" in the console's search bar). On a new project it says it isn't configured yet: click **Get started**, enter the app name and your email, choose **External**, add your email as contact, agree and **Create**.
4. On its [Audience](https://console.cloud.google.com/auth/audience) page, leave the app in **Testing**. Under **Test users**, click **Add users**, add your own Gmail address and **Save**. In Testing, Google ends the sign-in every 7 days; the app then shows a banner and **Reconnect Google** in Settings → Google signs you back in. (Publishing would avoid the weekly reconnect, but **Publish app** can stay greyed out for a personal client; Testing works the same apart from that.)
5. On its [Clients](https://console.cloud.google.com/auth/clients) page, click **Create client**, choose Web application, and add this authorized redirect URI:
   - Using `http://localhost:8090` (the default): `http://localhost:8090/api/google/callback`
   - With `PUBLIC_ORIGIN=https://your_machine_name.your_tailnet.ts.net`: `https://your_machine_name.your_tailnet.ts.net/api/google/callback`

   Copy the client ID and secret from the dialog that follows.
6. Paste the client ID and secret into Settings → Google, Save, then **Connect Google account**. Leave both access boxes ticked on Google's consent screen; with one unticked the app revokes what it got and says so.

The client secret and the tokens are stored as encrypted secrets, like the AI keys. Disconnect revokes the token at Google.

## What it reads, changes and stores

- **Reads (Gmail):** mail from your alert senders (default `jobalerts-noreply@linkedin.com`), inbox replies (not promotions or social), LinkedIn InMails (`inmail-hit-reply@linkedin.com`, even under Social), cold emails from unknown senders that use recruiting words, your sent mail, and, for the audit, mail since the audit start date. A code filter drops newsletters, calendar notices and mail from senders unrelated to your jobs before any AI sees it (see [Code filter before AI](guide/email.md#code-filter-before-ai)).
- **Reads (Calendar):** events in the one calendar you choose (default `primary`).
- **Changes in Gmail:** only two things. It archives alert emails it parsed, and it creates, edits and deletes the drafts it made itself (it remembers their ids). It never touches another draft or message.
- **Changes in Calendar:** only events it created for your interviews. A recruiter's invite it linked to a round is followed (a move or delete there changes the round) but never edited or deleted by the app. Every request passes `sendUpdates=none`, so Calendar never emails or notifies anyone.
- **Stores (in the SQLite file):** the text of mail it read (capped at 20,000 characters, no attachments), alert postings, proposed changes, drafts, audit candidates, sync cursors and the connected address. Tokens are encrypted. Nothing is sent anywhere except to the AI provider of the task (below).
- Deleting a job also removes the Calendar events and Gmail drafts the app made for it.
- Scopes asked: `gmail.modify`, `calendar.events`, `openid`, `email`.

## The app never sends mail

It can create a draft; you open Gmail and press Send. Three layers keep it that way, all checked by `src/server/google/never-send.test.ts`:

1. No file under `src/` mentions a Gmail send endpoint or method (this test file is the only exception).
2. No Google SDK is in `package.json`; the app calls Gmail with plain `fetch`.
3. The Gmail request path refuses any URL naming a send (every method, odd casing, encoded slashes, the upload path) before it fetches.

## Schedule

All jobs run inside the app, only while it is running:

- **Mail check and calendar sync:** every 10 minutes. Right after each mail check, a round that ended in the last 3 days gets its thank-you draft, so it comes within 10 minutes of the round's end. A thank-you whose AI call or Gmail save failed is tried again the next day, not every 10 minutes. A change to a round (adding, editing or deleting one, or confirming one from an email) also starts a calendar sync right away; if one is already running, one more runs as soon as it finishes (several changes during one run share that one extra run), so the change doesn't wait for the next 10-minute run.
- **Daily list tidy and follow-ups:** once a day at the daily time (default 07:00). Old unsaved alert matches are removed after 30 days; follow-ups are drafted for applied jobs after 10 quiet days, at most 2 per job. Follow-ups wait until a mail check that started after the daily time has finished, so a reply that came in that morning is seen first.
- **Watched boards:** once a day at the daily time, one board at a time. Roles whose title passes the [target-title rule](guide/matches.md#the-matches-page) are added to Matches, and a new match that stops passing (say, after you change your target titles) is removed at the next check; the same role from an alert becomes one match that links to the board. When a role leaves the board, a new match is removed and a Look at later one is marked `No longer on the board`; saved and dismissed ones stay. A board that can't be read keeps its matches and shows the error, and the others still run.
- **Mail check window:** after a gap (an expired Gmail cursor), the check reads mail from a day before the last finished check, because Gmail reads `after:` dates in Pacific time. Messages already stored are skipped.
- **Shutdown:** stopping the app waits up to 8 seconds for a running job to finish and record its result before the database closes (Docker's stop timeout is 10). A run queued behind it is dropped.
- **Catch-up:** on start, any job that is due runs at once. A job skipped because Google wasn't connected runs after you reconnect.
- **Audit:** every minute while a scan is running, 20 messages at a time.
- Settings → Google → Background runs lists each job's last run (in the DOL time zone), counts and any error, and has a Run now button. It shows whenever anything has run, even while Google is disconnected, so backup and reminder errors stay visible.

## Settings → Google

- **Google account:** connected address, Connect, Reconnect, Disconnect.
- **Drafts and calendar:** From address (blank means your Gmail address) and Calendar ID.
- **Background runs:** the schedule above with last results and live progress.
- **Set up your Google client:** the steps and the redirect address with a copy button, then client ID and secret. Saving a different client ID while connected shows **Reconnect Google**: the old grant belongs to the old client.
- **Reconnect banner:** when Google stops accepting the connection (for example access revoked), a "Reconnect Google" banner shows at the top of every page and Gmail and Calendar work pauses until you reconnect.
- The alert senders, label and daily time have a form (Settings → Google → Job alerts). An address typed but not yet **Add**ed is saved with **Save** (or refused there if it isn't an address). The top-matches count, follow-up days and counts, audit start date are in the `google` settings object with the defaults above; they have no form yet. Target titles, locations and the remote switch have a form in Settings → Matches.

## Known limits

- LinkedIn digests list only 6 jobs in the email; "See all" jobs are not captured.
- Replies are read from 2 days before you connect. After a long gap (cursor expired) the app re-reads from the last successful check, up to 30 days.
- Switching the calendar ID leaves the app's old events in the old calendar (the interviews are pushed to the new one). Connecting a different Google account resets the sync state and leaves the old account's events and drafts there.
- The first sync pushes existing upcoming interviews into Calendar (migration 0019 marks them). If one isn't expected, deleting it in Calendar cancels the interview in the app.
- A length taken from Calendar is kept between 15 minutes and 8 hours (the interview form's range). A both-changed sync note that would take the job's notes past 10,000 characters is left out.
- Calendar IDs with `#` (holiday calendars) work.
- Review's text search ignores case only for plain letters (A to Z), so `zürich` won't match `Zürich`.
- A status you later redefine as an end doesn't dismiss existing drafts for jobs already in it (they are hidden from Today).
- A Gmail draft you schedule to send asks "Sent or deleted?" until it goes out; if it goes out more than a day later, tap **I sent it**, or it counts as deleted.
- The `state` value in Google's sign-in flow (OAuth, the standard way an app asks for access to your account) isn't tied to your login session. That's acceptable for one user on a private app.
