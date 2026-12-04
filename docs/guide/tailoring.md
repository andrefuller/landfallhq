[← Docs](../README.md)

# Tailored resumes, cover letters and applying

Tailoring builds a resume, cover letter and answers for one job from your profile. AI never writes a claim that isn't on your profile: code checks every bullet and sentence against the facts it cites, and nothing counts until you approve it.

- Click **Tailor** on the job page (in its right column), or **Tailor resume** when you paste a job.
- The AI reorders bullets and may reword, drop or swap one in, pick your headline and write the summary. You review each change.
- Anything the check can't tie to your profile is **blocked**. Remove it, edit it, or add it to your profile if it's true.
- **Approve resume** is refused while any issue is open or any swap is undecided.
- Only an approved version gets a PDF. Making a PDF checks again against your current profile.
- Every AI run and every save makes a new version. Old versions stay read-only.
- **I submitted it** on the Apply tab logs the application and the DOL row, and pins the exact versions you sent.

## Before you start

- Fill in **Contact details** on your profile. A resume copies them as typed.
- You can keep several summaries and headlines on your profile. The one tagged **On resume** is where tailoring starts; pick another with **Use on resumes** in its row's menu. The others stay on your profile, and every headline stays a choice in the review.
- Tailoring needs a resume import. The base resume is everything in your latest import, in its order. If your resume was imported before tailoring existed, import the PDF once more: skill groups, company location and the company positioning line only come from an import. Re-importing after renaming a role keeps that role's bullets.

<details>
<summary><b>Contact details</b></summary>

- Fields: first and last name, name, location, email, phone, website, LinkedIn, GitHub (with URLs).
- **First name** and **Last name** aren't printed on the resume. Today greets you by your first name, follow-ups sign with it, mail reading uses your full name to tell your messages apart, and the WS5 prints it when DOL tracking is on. **Name** is the one printed on the resume.
- A resume import offers the contact details on your resume, unticked, for fields still empty (**Fill in empty contact details**). A saved value is never replaced.
- A website, LinkedIn or GitHub written as an address also gets its https URL.
- An email with a common typo (gmial.com, gmail.con) shows "Did you mean …?" under the field. Tap it to fix. It never stops you saving.

</details>

<details>
<summary><b>Reviewing changes (Resume tab)</b></summary>

Bullets that aren't in your latest resume import (LinkedIn-only, added by hand, or from an older resume) are swap-in candidates. A reworded bullet cites exactly its own source fact.

| State | What it means | What you can do |
| --- | --- | --- |
| moved | Reordered ("moved up from #3") | Nothing to decide |
| reworded | Shows the change against your wording | **Remove** restores your original |
| swap-in | A candidate bullet from another source | **Accept swap** or **Reject**. Undecided until you choose. |
| blocked | Something not tied to your profile | **Remove**, edit, or **It's true, add to profile** |
| dropped | The AI left it out | **Keep** puts it back; **Remove** drops it again |

**Older roles**: edit a role on your profile and set **On resumes** to **Only when relevant** (it shows a **When relevant** tag). Such a role is left off the base resume, and tailoring adds it only when it helps that job, such as startup or from-scratch work the posting asks for. On the Resume tab every role has an **On this resume** checkbox, so you can add or remove any role on one resume; a role left off counts no issues. Roles set to **Always** are never dropped by the AI.

On your profile, a fact you add, edit, move or put on resumes flashes green once it's saved, and **Delete** folds it away at once (it comes back with a note if it can't be deleted). Save buttons there and in Settings say **Saving…** while they save.

**Projects** is an optional section. Add projects on your profile (a name and a description). For each job the AI shows only the ones that help, most relevant first, lightly reworded, and each description is checked against its own project like a bullet. In the review, tick a project to show it or untick it to leave it out, and **Edit** its text. Nothing is printed when no project is shown. Versions from before projects show only projects from your resume import.

If you close the review with unsaved edits, it asks before discarding them.

</details>

<details>
<summary><b>How the fact check works</b></summary>

- A number, name or skill that isn't in the cited facts, or a bullet citing no fact, is blocked. Each blocked part says what's wrong and how to fix it.
- A time span ("15 years", "10+ years", "half a decade") must fit your time in your roles.
- **Show next** steps through each blocked part. Editing a blocked part re-checks it when you save.
- When a flag isn't a claim about you (for example "Product" in "worked with Product and Design"), **Not a claim, keep it** clears it (**Keep this phrase** for a stock phrase). It comes back if you edit that text. "Not traced to your profile" can't be kept.
- Not flagged: everyday words at the start of a sentence, team names (Product, Design, QA…), and job titles of people you worked with ("QA engineers", "worked with a QA engineer"). "As a QA Engineer" or "promoted to Principal Engineer" is still checked.
- Lowercase names that aren't ordinary English ("phd", "mit") must be on your profile.
- A multi-word skill counts as a whole: "Google Cloud" on your profile doesn't clear "Google" alone.
- Written-out counts ("twelve quarters"), ranks ("the first engineer") and digits in any script are checked like any number.
- The Cover letter and Answers tabs use the same check.

</details>

<details>
<summary><b>Versions and approval</b></summary>

- Restore copies an old version into a new one. Approval belongs to one version, so a changed resume is a new version that needs approving.
- In **Versions**, your working version says **Edit**; older ones say **Open** and are read-only.
- Approval is checked by the server against your current facts.
- Approving keeps a copy of what the version shows (contact details, roles, companies, education; for a cover letter: name, company, date), so its PDF keeps showing what you approved. Drafts always use your current profile.
- An approved version says "Your profile changed since you approved this" when you later change or delete something it shows (a role, bullet, skill, education entry or your name), change your name after approving a cover letter, or change the company color. It makes no new PDF and isn't ready to apply until you choose **Approve again**.
- An unapproved version previews with a "Draft" watermark.

</details>

## Resume PDFs

An approved resume becomes a US Letter PDF. PDFs are made by a separate **Gotenberg** container (headless Chromium), never inside the app. See [Install](../install.md#pdf-service-gotenberg) to start it.

- If Gotenberg isn't running, **Open print page**, use Print → Save as PDF, then **Upload PDF** (up to 10 MB).
- Making or uploading a PDF re-checks the resume against your current profile. If a cited fact changed or was deleted since approval, it's refused until you fix it.
- PDFs are stored in `/data/uploads`. A newer PDF for the same version replaces the old one.
- The **PDF** section sits under the resume, as it does under the cover letter. Before approval it has **Open print page** for a draft (watermarked); **Make PDF** comes with approval.
- Under `pnpm dev`, the PDF section always uses the print-and-upload fallback.

<details>
<summary><b>Layout and company color</b></summary>

- Header: your name in capitals, your title, then location and phone, then email and links, each with a small icon. The cover letter uses the same header without the title line.
- A link saved with no display text shows its shortened address (`example.com`, `in/yourname`). An empty one isn't listed.
- **Use {company}'s color** (in the Tailor sheet, off by default, per job) puts the company's document color on the heading rules, title line, contact icons and the cover letter's "Hiring team" line. Text stays black. Light colors are darkened to read well on white (4.5:1).
- Changing the color or the switch after approving asks for **Approve again**.

</details>

<details>
<summary><b>PDF service security</b></summary>

- Gotenberg publishes no ports and sits on an internal-only Compose network shared with the app. It has no internet access.
- The app sends the HTML, stylesheets and fonts as files. Gotenberg never fetches the app's URLs. Webhooks and URL downloads are off.
- Chromium-only image (no LibreOffice), read-only filesystem, `no-new-privileges`, all capabilities dropped, 512 MB memory limit.

</details>

## Cover letters, answers and applying

The review sheet has four tabs: Resume, Cover letter, Answers and Apply. The same rules apply: AI text is checked against your profile, and nothing counts until you approve it.

- The resume and cover letter work the same way. Each tab shows its version and state, **Versions**, **Approve** and a ⋯ menu at the top, and a **PDF** section at the bottom (the print page any time, the PDF once approved). **Discard** and **Save changes** appear along the bottom while you have unsaved edits; the Answers tab works the same way.

- **Cover letter:** an opening, up to two proof points and a close. Proof points cite profile facts.
- **Draft again…** (the ⋯ menu on the resume and the cover letter): say what to change, such as "lead with the MediaMath team" or "keep it under 200 words", and the AI revises the current draft. Leave it empty for a fresh draft. With unsaved edits, it asks first. Your instructions can change length, order, tone and emphasis, but not the fact checks: anything your profile doesn't support is still flagged.
- **Answers:** paste the application's questions. Answers are labelled **About you** (cites facts) or **Why here** (uncited, still checked).
- **Standard answers** (Settings): work authorization, salary, start date and relocation. You type them once; AI never writes them.
- **Apply:** shows the posting link (or a ready email) and the documents to attach once everything is approved and still passes the check.

<details>
<summary><b>Cover letter rules</b></summary>

- The opening and close need no citation but are still checked for names, skills and numbers.
- A stock phrase ("team player", "hit the ground running") triggers one redraft; any left is flagged. Spacing or hyphen variants still count.
- In the opening and close and in "Why here" answers, a skill, name or number that's in the job text passes and is labelled **From the job**. Time spans never come from the job. A multi-word name must appear whole in the job.
- Proof points, resume bullets and "About you" answers are checked against your profile only.
- Approve, then the PDF section makes a one-page letter (or print and upload, as for resumes).

</details>

<details>
<summary><b>Answers and standard answers</b></summary>

- An AI answer on a standard-answer topic (sponsorship, visas, right to work, pay, notice, start date, relocation) is dropped. A false positive means you write that answer yourself.
- Each answer and each standard answer has a Copy button.
- Until a version exists, standard answers are read-only. You can use them as a starting version to edit per job.
- **Draft again** with unsaved edits asks first.

</details>

<details>
<summary><b>Apply and I submitted it</b></summary>

- Ready means the newest resume version is approved, the newest cover letter version (if any) is approved, and each still passes against your **current** profile. Otherwise the tab says what to approve or review first, or where to make a missing PDF.
- Written answers are included only when their newest version is approved and still passes.
- For an email job, Apply gives a ready To, Subject and body with Copy buttons.
- **I submitted it** creates the application and its DOL row (the other way is **I applied** on the job page). It pins the resume, cover letter and answers versions sent. A pin is refused unless it's the newest, approved and still passing; nothing is written then.
- The job's Overview then shows an Application card that opens those exact versions and PDFs. Later edits don't change them.
- If no answers version is pinned, the standard answers shown are saved with the application. If Settings changed in another tab meanwhile, nothing is logged and you're asked to reload.
- A sent version's PDF can't be made or uploaded again.
- Deleting a pinned version clears the pin but keeps the application. Deleting the application's DOL row lets you use **I submitted it** again. Deleting a job deletes its PDFs.

</details>
