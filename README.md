<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/lockup-horizontal-dark.svg">
    <img src="docs/brand/lockup-horizontal.svg" alt="landfall HQ" width="360">
  </picture>
</p>

<p align="center">
  <b>A self-hosted, single-user job search HQ.</b><br>
  Find roles, tailor applications, track every recruiter and interview, and optionally keep the New York State Department of Labor (NY DOL) work search log, with AI that never invents anything about you.
</p>

<p align="center">
  <a href="https://github.com/andrefuller/landfallhq/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/andrefuller/landfallhq/actions/workflows/ci.yml/badge.svg"></a>
  <!-- x-release-please-start-version -->
  <a href="CHANGELOG.md"><img alt="Version 0.16.2"
    src="https://img.shields.io/static/v1?label=version&amp;message=0.16.2&amp;color=0284c7"></a>
  <!-- x-release-please-end -->
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=black">
  <img alt="Self-hosted with Docker" src="https://img.shields.io/badge/self--hosted-Docker-2496ed?logo=docker&logoColor=white">
  <img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/today-dark.png">
    <img src="docs/screenshots/today-light.png" alt="The Today page: the DOL week ring, today's interviews and tasks, and jobs waiting on a reply" width="860">
  </picture>
</p>

<p align="center"><sub>Screenshots use made-up demo data.</sub></p>

## Features

- **Today**: one page for the day: interviews and tasks, what happened earlier, outcomes to record, and jobs gone quiet.
- **Pipeline**: every job by status, with contacts, logged calls and emails, interview rounds and tasks.
- **Matches**: job alert emails and watched Greenhouse, Lever and Ashby boards, ranked by a quick fit score. Swipe to save or dismiss.
- **Email**: company replies are matched to jobs. The app does the safe changes and asks before the rest, each with Undo. Follow-up and thank-you drafts go into Gmail. **The app never sends mail.**
- **Calendar**: rounds go to Google Calendar, and the app follows the recruiter's invite when they move or cancel it.
- **Tailoring**: a resume, cover letter and screening answers for each job. A code check ties every claim to a fact on your profile, nothing counts until you approve it, and approved versions print as PDFs.
- **NY DOL log (optional)**: off on a new install; turn it on in Settings → DOL. The weekly work search record fills from what you confirm and exports the official WS5, the weekly work search record form. A back-scan audits past weeks.
- **Offers and Analytics**: compare offers side by side, and see your response rates and DOL weeks in numbers.
- **Ask**: ask about your search in plain words; answers come from your data, with links, and every number is checked.
- **Phone**: install it to the home screen over Tailscale, get reminders through your own ntfy, and share jobs from Safari.

<details>
<summary><b>More screenshots</b></summary>

| Pipeline                                                                           | Offers                                                                                   |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| ![Pipeline grouped by status](docs/screenshots/pipeline-dark.png)                  | ![Two offers and a baseline compared](docs/screenshots/offers-dark.png)                  |
| **DOL work search**                                                                | **DOL log**                                                                              |
| ![The DOL week with suggestions to log](docs/screenshots/dol-light.png)            | ![Logged employer contacts, each with its result](docs/screenshots/dol-log-dark.png)     |
| **Analytics**                                                                      | **Contacts**                                                                             |
| ![DOL activities per week and response rates](docs/screenshots/analytics-dark.png) | ![Contacts with their jobs and when you last spoke](docs/screenshots/contacts-light.png) |

| Phone: Today                                                                         | Phone: Pipeline                                                                             |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| <img src="docs/screenshots/today-phone-dark.png" alt="Today on a phone" width="300"> | <img src="docs/screenshots/pipeline-phone-light.png" alt="Pipeline on a phone" width="300"> |

</details>

## How it works

```mermaid
flowchart LR
  G[Gmail] -->|every 10 min| F[Code filter]
  B[Watched job boards] -->|daily| M[Matches]
  F -->|what survives| AI[AI read: Claude or local Ollama]
  AI --> C[Cards: done for you, waiting for your OK]
  C --> P[Pipeline, rounds, tasks]
  M --> P
  P --> T[Tailor: resume, cover letter, answers]
  T -->|fact check, your approval| PDF[PDFs and Apply]
  P --> D[DOL suggestions]
  D -->|you confirm| W[WS5 log and export]
  P -->|drafts only| G
  P <-->|rounds and invites| Cal[Google Calendar]
```

1. **Everything runs on your machine.** It is one Node app with a SQLite file in Docker, published only on `127.0.0.1`. Your phone reaches it over Tailscale.
2. **Code first, AI second.** A code filter drops newsletters, calendar notices and mail from senders unrelated to your jobs before any AI sees it. Each AI task has its own provider, and Settings shows where each task's data goes.
3. **AI proposes; code checks; you decide.** AI text must cite your profile facts, and a code check removes anything it can't trace. Status changes, DOL entries and applications wait for you.

## Install and run

Requires [Docker](https://docs.docker.com/get-started/get-docker/) with Compose, and Git. These steps work on Linux and Windows (PowerShell or cmd); Mac users see below.

1. Get the code and go into the folder:

   ```sh
   git clone https://github.com/andrefuller/landfallhq.git
   cd landfallhq
   ```

2. Copy the example settings file. On Linux: `cp .env.example .env`. On Windows: `copy .env.example .env`.

3. Make your encryption key. It protects the API keys and Gmail access you save in the app:

   (The first time, this downloads Node's image, about 80 MB.)

   ```sh
   docker run --rm node:24-bookworm-slim node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

   (`openssl rand -base64 32` does the same if you have it.) Open `.env` in a text editor, paste the key after `LANDFALL_SECRET_KEY=` with no spaces or quotes, and save. Keep a copy somewhere safe, like a password manager: if you lose it, saved secrets become unreadable.

4. Linux only: create the backup folder so the app can write to it.

   ```sh
   mkdir -p ../landfallhq-backups && sudo chown 1000 ../landfallhq-backups
   ```

5. Build and start the app, then read its log for your setup code:

   ```sh
   docker compose up -d --build
   docker compose logs app
   ```

   Look for the line `landfallhq: no account yet. Open http://localhost:8090/login and enter setup code ABCD-2345`. If the line isn't there yet, wait a few seconds and run it again; if there are several, use the last one.

6. Open <http://localhost:8090>, fill in the "Create your account" form with that setup code, then go to **Pipeline → Add job** and add your first job.

**On a Mac**, you can keep the key in the Keychain instead of `.env`. Leave `LANDFALL_SECRET_KEY` empty and run `scripts/key init` once. Then use `pnpm dc`, which is `docker compose` with the key, in place of `docker compose` for every command, including `logs app`. See [Install and run](docs/install.md#on-a-mac-keep-the-key-in-the-keychain).

Add AI keys in **Settings → AI**. Tracking, contacts and the DOL log work without one. See [Install and run](docs/install.md) for the details.

<details>
<summary><b>Optional add-ons</b></summary>

| Add-on    | What it gives you                                             | Guide                                            |
| --------- | ------------------------------------------------------------- | ------------------------------------------------ |
| Tailscale | The app on your phone, installed to the home screen           | [Phone](docs/phone.md)                           |
| Google    | Matches from alerts, reply cards, Gmail drafts, Calendar sync | [Google](docs/google.md)                         |
| Gotenberg | One-click resume and cover letter PDFs                        | [Install](docs/install.md#pdf-service-gotenberg) |
| ntfy      | Interview and DOL reminders on your phone                     | [Notifications](docs/notifications.md)           |
| Ollama    | Keep mail reading on your own machine                         | [AI](docs/guide/ai.md)                           |

</details>

<details>
<summary><b>Privacy at a glance</b></summary>

- Data stays in one SQLite file in a Docker volume, with nightly backups to a folder you choose. Saved secrets are encrypted with a key kept in your `.env` file (or the macOS Keychain on a Mac).
- AI tasks send only what each task needs to the provider you pick. Alerts, the DOL audit and the weekly summary use local Ollama by default. [Which task sends what](docs/guide/ai.md#which-ai-task-sends-what-where).
- In Gmail, the app only archives parsed alerts and manages its own drafts. A test checks that no send call exists. Calendar changes touch only the events the app created.

More in [Security and privacy](docs/security.md).

</details>

## Documentation

All guides are in **[docs/](docs/README.md)**: setup, each part of the app, backups, security and development.

## Disclaimer

- landfallhq is a personal project. It is not affiliated with or endorsed by the New York State Department of Labor, Google, LinkedIn or any job board or AI provider.
- The DOL log and the WS5 export help you keep your record; they are not legal advice. You are responsible for what you report and for meeting your work search requirements.
- AI can be wrong. The app checks AI text against your profile, but read every resume, letter, answer and email before you use it. Offer comparisons are arithmetic on your numbers, not financial advice.
- Use your own Google and AI accounts within their terms. The software is provided as is, with no warranty.

## License

Copyright © 2026 André Fuller. Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only).

You can use, change and share landfallhq freely. If you share a changed version, or run one for other people over a network, you must offer them its source under the same license.
