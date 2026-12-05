[← Docs](README.md)

# Development

Requires Node 24+ and pnpm. `scripts/key run`, which `pnpm dev` and `pnpm dc` use, takes the encryption key from the macOS Keychain, or from `.env` when the Keychain has none. On Linux or WSL, skip `scripts/key init` and paste a key after `LANDFALL_SECRET_KEY=` in `.env` instead.

```sh
pnpm install
cp .env.example .env && scripts/key init   # Mac only
scripts/key run pnpm exec tsx --env-file=.env src/server/cli.ts user:create --username your_username
pnpm dev                          # API on :8090, app on http://localhost:5173
```

| Command            | What it does                                          |
| ------------------ | ----------------------------------------------------- |
| `pnpm test`        | Server and web tests (Vitest), on half the CPU cores  |
| `pnpm check`       | Lint and format check (Biome)                         |
| `pnpm typecheck`   | TypeScript: server, web and `scripts/`               |
| `pnpm build`       | Production build into `dist/`                         |
| `pnpm db:generate` | New migration after editing `src/server/db/schema.ts` |
| `pnpm icons`       | Regenerate `public/icons` from `docs/brand/*.svg`     |
| `pnpm screenshots` | Retake the README screenshots from made-up demo data  |

`pnpm screenshots` builds the app, starts it on port 8199 (or `SCREENSHOTS_PORT`) with a throwaway database in a temp folder, fills it with the demo data in `scripts/demo-seed.ts`, and saves each page in light and dark to `docs/screenshots`. Then it stops the app and deletes the folder; your real app and data are never touched. Dates are relative to the day you run it, and DOL is turned on in the demo. The first time, install the browser with `pnpm exec playwright install chromium`.

Before a pull request, run all four: `pnpm check && pnpm typecheck && TZ=UTC pnpm test && pnpm build`. `TZ=UTC` runs the tests in Coordinated Universal Time (UTC). CI runs the same checks plus a Docker build on every pull request and on each push to `main` (see [Data, backups and updates](operations.md#dependency-updates)).

## Stack

| Part | Uses |
| --- | --- |
| Server | Node 24, Hono, Drizzle ORM on SQLite (better-sqlite3), Zod |
| Web | React 19, Vite, Tailwind CSS, Radix UI; installable as a Progressive Web App (PWA) |
| PDFs | Gotenberg (headless Chromium) in its own container |
| Tests and lint | Vitest, Testing Library, Biome |

## Layout

| Path | What's there |
| --- | --- |
| `src/server/` | API routes, background jobs (mail, calendar, boards, backups), AI tasks, DOL forms |
| `src/web/` | The React app: pages, features, components |
| `src/shared/` | Types and Zod schemas shared by both |
| `src/resume/` | Resume and cover letter rendering for PDFs |
| `src/server/db/migrations/` | SQL migrations, run on start-up |
| `docs/` | User and operator docs |

The main pages (Today, Review, Pipeline, Contacts, DOL, Offers, Analytics, Profile and Settings) share one frame: centred at `max-w-6xl` while loading, after a failed load and with a job open, and opening with `TitleRow` (`src/web/components/title-row.tsx`). Beside the title go at most three controls, at most one of them a filled primary button (a switch counts as one), each 44px tall on a phone. `src/web/pages/page-layout.test.tsx` checks all of it. The open job's page keeps the same laws: on every tab at most one filled primary button is in view and every control is 44px tall on a phone, and its Actions column holds four controls besides the status (`src/web/pages/job-page-layout.test.tsx`).
