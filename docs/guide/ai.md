[← Docs](../README.md)

# AI

AI reads resumes, job pages, recruiter threads and mail, scores fit, and writes prep briefs. Each task runs on the provider and model you choose.

- Four providers: Claude, OpenAI, OpenRouter and Ollama (runs on your machine, no key). Enter keys in **Settings → AI**. Keys are stored encrypted and never shown again.
- Tasks default to Claude, so until you add that key (or move the task) resume import, job paste, company details, fit scores, thread paste and the prep brief are unavailable. LinkedIn import, tracking and the DOL log work without a key.
- Each task has its own provider, model and temperature. Every task in the picker shows where its data goes: "Sends data to Anthropic", "Sends data to OpenAI", "Sends data via OpenRouter to the model's provider" or "Stays on this machine".
- Switch a task to Ollama to keep its content on your machine.
- You review imports and thread pastes before anything is saved. Fit-score citations that aren't real profile facts are removed.
- Monthly token totals are on the same page.

<details>
<summary><b>Models and prices</b></summary>

- The picker lists each provider's models, fetched with your key, cached for 24 hours (**Refresh model lists** fetches again).
- Only OpenRouter shows prices (input and output per million tokens). OpenAI's list shows chat models only.
- Every reply is capped at 16,000 output tokens, or the model's own lower limit when known.

</details>

<details>
<summary><b>Profile import and job paste</b></summary>

- Import from a resume PDF (needs a key) and/or a LinkedIn export ZIP (no key, no AI), in either order. You review changes before anything is saved.
- A resume line with a number, skill or title that isn't in the PDF's own text starts unticked.
- Paste a job as a link or text, with duplicate detection. A requirement left without a real citation in the fit score shows as missing.
- Updating a job from text, a link or a PDF uses the same task and sends the same kind of text (for a PDF, its text, not the file). You review every change before anything is saved.

</details>

<details>
<summary><b>Thread paste</b></summary>

Paste a recruiter thread (LinkedIn message or email) from the paste box or a contact. You review what it found; **Confirm** adds the contact, job, interactions and a follow-up task.

- A call or interview becomes a DOL row only when you tick it, and only with a stated date on or before the paste date. A message you received never qualifies; your own do unless dated in the future.
- A ticked DOL row follows its message's date. Switching a message to Inbound unticks it.
- Pastes over 30,000 characters are refused before any AI read.
- If the thread names a job you already have at that company, Confirm reuses it (an open one first, else the newest).
- If the hiring company isn't named, type it in **Employer name**. A new job needs one.
- If the paste is an email already stored, you get **This email is already in the app** with **Open it** or **Paste anyway**. Pasting anyway marks that message **Already logged** (unticked) and skips tasks and rounds you already have.
- Portfolio, design or case-study reviews get the "Portfolio review" interview type.

</details>

<details>
<summary><b>Interview prep brief</b></summary>

- Built from your profile, the job and what you know of the interviewers. It speaks to you as "you", with stories in the first person so you can say them as written.
- Uses Opus by default, so it costs more than other tasks. Change the model in **Settings → AI**.
- Pasting a bio for an interviewer saves it to their notes, adding or reusing a contact and linking them to the job.
- Its footer names the model that wrote it. **Regenerate** makes a fresh one.

</details>

<details>
<summary><b>Company logos, details and color</b></summary>

- With a website set, the company's logo and details are fetched automatically. Logos are stored in `/data/logos` and served from the app. The fetcher refuses private and loopback addresses.
- Requests to company sites and icon hosts use the User-Agent `landfallhq/0.3 (+self-hosted job tracker)`.
- If a logo can't be fetched, use **Upload logo** (PNG, JPEG, GIF, WebP or ICO, up to 512 KB) or **Paste image URL**. A logo you supply is kept on refresh until **Remove logo**.
- The card shows a document color read from the logo (**Change**), or "None in the logo" (**Set**). It's used only when you turn it on in Tailor (see [Tailoring](tailoring.md#resume-pdfs)). A color you set is kept; otherwise a new logo clears it so it's read again.

</details>

## Ollama on the same machine

- Alert emails and the DOL audit back-scan run on Ollama by default, so that mail stays on your machine.
- Company replies and recruiters' first messages run on Claude by default and go to Anthropic. Switch `mail_triage` to Ollama in **Settings → AI** to keep them local. `audit_scan` has its own row and doesn't follow.
- Ollama must be running with the model pulled (`ollama pull qwen2.5:7b-instruct`). Without it, those messages wait as "Needs Ollama" and nothing is lost.

<details>
<summary><b>Setup and speed</b></summary>

- Default model `qwen2.5:7b-instruct`; if too slow, use `qwen2.5:3b-instruct` (set in **Settings → AI**).
- Base URL defaults to `http://host.docker.internal:11434/api`; change it under Provider keys. No redeploy needed.
- On Linux with Docker Engine, `host.docker.internal` doesn't exist by default: add `extra_hosts: ["host.docker.internal:host-gateway"]` to the `app` service in a Compose override file, and have Ollama listen on Docker's bridge address instead of 127.0.0.1: `OLLAMA_HOST=172.17.0.1:11434` (`ip -4 addr show docker0` shows yours). Docker must be running before Ollama starts, and the `ollama` command on the host needs the same `OLLAMA_HOST`. Don't use `0.0.0.0`: Ollama has no password, so that opens it to your whole network. If you must, block port 11434 from outside with your firewall.
- Mail AI runs one message at a time, off the request path. Replies on Claude never wait on Ollama.

</details>

## Which AI task sends what where

| Task                                           | Default | Sends                                                                                                                                                                                                                                                               |
| ---------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alert_extract` (Read alert emails)            | Ollama  | The alert's subject and first 8,000 characters                                                                                                                                                                                                                      |
| `mail_triage` (Read company replies)           | Claude  | Replies: the subject and the whole reply (up to 20,000 characters), plus the job's title and company, its contacts' names, roles and email addresses, its interview rounds and open tasks. A recruiter's first message: the subject and its first 2,000 characters. |
| `audit_scan` (Scan old mail for the DOL audit) | Ollama  | Each of your sent messages and hiring-system emails since the audit start that passes the code filter: its subject and first 2,000 characters                                                                                                                       |
| `follow_up` (Follow-ups and thank-yous)        | Claude  | The job title, company, recipient name, interview people and kind, and your name; no email bodies                                                                                                                                                                   |
| `offer_weigh` (Things to weigh on offers)      | Claude  | Your current offers' numbers, work mode and note, dates, company names, job titles and notes, the worked-out totals, and the baseline; never your profile, contacts or mail                                                                                         |
| `analytics_summary` (This week in words)       | Ollama  | The page's counts, rates and week dates only; never job titles, companies, people or mail                                                                                                                                                                           |
| `ask` (Ask anything)                           | Claude  | Your question, the chat's earlier messages, and what the chat looks up for it: job titles, companies, statuses and dates, contact names and roles, rounds with their people and "They asked for", tasks, job descriptions, prep briefs (which quote your profile stories), DOL entries and offer numbers, and a job's tailored resume and cover letter only when the AI judges the question is about them. Email addresses, phone numbers and links are removed, even from notes. Never email or contact details. |

Other tasks send their content to their provider:

- your first name from **Profile → Contact details**, so a letter, brief or draft is written for you (without one, they say "the applicant")
- resume text, pasted job pages and company homepage text
- the profile facts used for the fit score
- recruiter threads and prep-brief inputs

Change any of them in **Settings → AI**.

A follow-up draft must pass the same fact check as the rest of the app (a technology in the job title, such as Rust in "Senior Rust Engineer", still has to be on your profile). A blocked draft never reaches Gmail; you can write it yourself.
