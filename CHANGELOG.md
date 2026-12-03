# Changelog

Versions up to 0.16.1 were developed in a private repository, so their entries have no pull request or commit links.

## [0.16.3](https://github.com/andrefuller/landfallhq/compare/v0.16.2...v0.16.3) (2026-12-03)


### Fixes

* **deps:** bump the production-dependencies group with 4 updates ([#8](https://github.com/andrefuller/landfallhq/issues/8)) ([66abe83](https://github.com/andrefuller/landfallhq/commit/66abe833d7ede565a8742fd6020807703ee941c1))

## [0.16.2](https://github.com/andrefuller/landfallhq/compare/v0.16.1...v0.16.2) (2026-12-03)


### Fixes

* scripts/key run falls back to the key in .env ([#5](https://github.com/andrefuller/landfallhq/issues/5)) ([038ae04](https://github.com/andrefuller/landfallhq/commit/038ae046dce802803b40d9fafc1b459ae4c8d1f3))

## 0.16.1 (2026-12-02)


### Fixes

* **deps:** Bump binwiederhier/ntfy from v2.38.0 to v2.38.3
* **deps:** Bump node from `dc26ae9` to `873f586`
* **deps:** Bump the minor-and-patch group with 14 updates

## 0.16.0 (2026-12-02)


### Features

* Delete on Activity entries, written to the audit log
* Redraft takes your notes and revises your own wording


### Fixes

* show the full email on the Drafts to send card

## 0.15.0 (2026-12-01)


### Features

* an optional Projects section that tailoring picks per job
* roles shown only when relevant, and a per-resume switch for every role
* Use on resumes picks which summary or headline tailoring starts from


### Fixes

* a draft follows the person's newer email to its thread, and a thank-you hears the whole round
* a project description never repeats the project's name
* a resume heading never ends a page without its details
* note a sent resume and tick its task only when the sent email carried it
* the Preview tab says the print page shows the saved version, and can save first

## 0.14.0 (2026-11-30)


### Features

* Ask sees fit, matches, waiting mail, profile, answers, companies, the DOL audit and wrap-up


### Fixes

* pasted emails always land on a job, and clear the same email from Unmatched
* split the job page's Activity, People and Interviews tabs into their own files

## 0.13.0 (2026-11-30)


### Features

* Ask sees job activity, contacts, analytics and the guides
* certify each DOL activity the way the site asks
* faster Contacts search
* keep each email's attachment names, and show them in Activity
* lighter animations, faster Pipeline search, deferred list rows
* load pages on demand, share one settings read, and reload for a new build
* share the Google status and contacts reads


### Fixes

* Ask answers on its last step instead of running out mid-lookup
* Ask's app line names the model's provider setting, not its privacy note
* certify DOL weeks the way Unemployment Services asks
* never delete a sent email as a leftover draft, say when mail was deleted, log draft deletes
* one Certify section per DOL week, and no repeated keys from AI text
* safe Enter for input-method typing, and no zod in the browser
* stop the flaky test timeouts under full-suite load

## 0.12.0 (2026-11-28)


### Features

* let the chat read a job's tailored resume and cover letter
* say what to change when tailoring or drafting again
* tell the chat which page a question was asked from


### Fixes

* handle the resume and cover letter drafts the same way
* write the cover letter as a letter from the applicant

## 0.11.2 (2026-11-25)


### Fixes

* CSV exports open right in Excel and guard more formula tricks
* delete the tests' temp folders when a test run ends
* grow the login wait per miss, and use a made-up user in tests
* harden login limits, mail sync, board checks and AI link checks
* the document color picker saves every pick

## 0.11.1 (2026-11-23)


### Fixes

* Back from a job returns to the Pipeline list
* DOL log as one readable entry layout, and no dialog overflow
* polish the update dialog: focus, Cancel while saving, labels, tests
* show the README version badge

## 0.11.0 (2026-11-23)


### Features

* update a job from a recruiter's message, a link or a PDF


### Fixes

* call the job seeker they/their everywhere
* show an updated job at once, read links with @ as web, one Choose a PDF

## 0.10.0 (2026-11-23)


### Features

* golden-ratio spacing, type and layout, and a full-size HQ wordmark


### Fixes

* call the job seeker they in the DOL audit prompt
* call the job seeker they in the email-reading prompt
* name the applicant from Settings in AI prompts
* put From your email in the main column on Today and the job page

## 0.9.0 (2026-11-19)


### Features

* install anywhere with a first-run account page

## 0.8.1 (2026-11-19)


### Fixes

* **settings:** a dol PUT with some fields keeps the saved rest

## 0.8.0 (2026-11-19)


### Features

* **dol:** make DOL tracking optional with an off switch

## 0.7.0 (2026-11-19)


### Features

* **dol:** log work reported on the certification as one activity
* **dol:** suggest a daily job search from match reviews; resume emails are applications
* **dol:** WS 5 (11/26) form, same-day rule and a Certify view

## 0.6.1 (2026-11-19)


### Fixes

* **deps:** Bump binwiederhier/ntfy from v2.37.1 to v2.38.0
* **deps:** Bump node from 24.22.2-bookworm-slim to 24.22.3-bookworm-slim
* **deps:** Bump the minor-and-patch group across 1 directory with 15 updates

## 0.6.0 (2026-11-19)


### Features

* installable on iPhone, and a share target that opens the paste flow
* move a task with no job or person from the agenda
* read a job page built by JavaScript from its JSON-LD posting
* tick tasks off the agenda; move or delete them from a panel


### Fixes

* **dol:** suggestion buttons read Log it, Edit, Not applicable
