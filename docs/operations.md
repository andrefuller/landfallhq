[← Docs](README.md)

# Data, backups and updates

Where your data lives, how backups and restores work, how to export everything, and how dependency updates and releases are handled.

## Data and backups

All data lives in the `landfallhq-data` Docker volume: one SQLite file (`/data/landfall.db`) plus `uploads/` and `logos/`.

**Nightly backup.** The app copies the live database (no need to stop it), archives it with `uploads/` and `logos/`, and writes `landfallhq-nightly-YYYY-MM-DD.tgz` to the backup folder. The time (`data.backupTime`, default 03:00) and the days to keep (`data.keepDays`, default 14) are settings with no form yet. Settings → Data shows the newest backup and has **Back up now**. If the app was off at the backup time, it backs up on the next start. A failed nightly backup waits for the next 24 hours before it tries again. If another backup is running at that moment (**Back up now** or `landfall backup`), the nightly one tries again a minute later.

**Pruning.** Only nightly files older than the keep days are deleted. Manual backups and any other file are never pruned.

**Manual backup.** `docker compose exec app landfall backup [label]` (on a Mac, `pnpm backup [label]`) writes `landfallhq-YYYY-MM-DD-pre-label.tgz` and prints the file name; for example, `landfall backup upgrade` writes `landfallhq-2026-12-02-pre-upgrade.tgz`. Pass the label without `pre-`: it is 1 to 40 lowercase letters, digits and `-`, and defaults to `manual`. A second one with the same label on the same day never replaces the first: it gets `-2` (then `-3`, …), as in `landfallhq-YYYY-MM-DD-pre-label-2.tgz`. Run it before anything risky, for example `docker compose exec app landfall backup upgrade`.

On a Mac, run the `docker compose` commands on this page as `pnpm dc …` so they get the key from the Keychain.

**Before upgrading from 0.3.x (`pnpm backup` doesn't exist yet).** Stop the app and archive the whole volume:

```sh
docker compose stop
mkdir -p ../landfallhq-backups
docker run --rm -v landfallhq_landfallhq-data:/data -v "$PWD/../landfallhq-backups":/backup busybox tar czf /backup/landfallhq-$(date +%F)-pre-upgrade.tgz -C /data .
docker compose start
```

It restores the same way as the others (below).

**What a backup holds.** Each `.tgz` is the full database in plain text: all mail text, contacts, the password hash and the encrypted secrets. The key that decrypts the secrets is not in it. The files sit readable in the backup folder, so treat them as private.

**Where they go.** The host folder `../landfallhq-backups` (next to this project), or the folder in `LANDFALL_BACKUP_DIR` (use the same path in the restore command below). It is mounted at `/backups` in the app, and `BACKUP_DIR=/backups` is set in `compose.yaml`.

On Linux, create the folder first and let the container's `node` user (uid 1000) write to it, e.g. `mkdir -p ../landfallhq-backups && sudo chown 1000 ../landfallhq-backups`. Otherwise Docker creates it owned by root, and every backup fails with a permission error (`EACCES`), shown in Settings → Data and in the log as `landfallhq: backup failed: …`.

**Leftover files.** A backup that is cut off can leave `.tmp-*` folders and `*.partial` files in the backup folder. While a backup runs it holds `.backup.lock` in the folder, so the app and a manual backup never run one at the same time. The lock records which process holds it. A lock is treated as left over and replaced when its process is gone (a manual backup stopped with Ctrl-C, or an app that restarted) or it's older than an hour. If two backups find the same old lock at once, only one takes it and the other stops as busy. The backup that takes it removes all leftovers, since only the lock holder writes them. Each archive is flushed to disk before it gets its final name. Don't keep your own files with those names there.

**Restore.** Stop the app, extract the archive into the volume, start the app:

```sh
docker compose stop
docker run --rm -v landfallhq_landfallhq-data:/data -v "$PWD/../landfallhq-backups":/backup busybox sh -c 'rm -f /data/landfall.db-wal /data/landfall.db-shm && tar xzf /backup/landfallhq-nightly-YYYY-MM-DD.tgz -C /data && chown 1000:1000 /data'
docker compose start
```

Use the real file name. The `chown` matters when the volume is new (after `down -v` or on another machine): Docker creates it owned by root, and the app runs as uid 1000, so it could only open the database read-only. The volume name is `landfallhq_landfallhq-data` when the project folder is `landfallhq`; check `docker volume ls` if yours differs.

**Off-device copies are yours.** A backup on the same machine doesn't survive losing it, and a disk that isn't encrypted is readable by anyone who holds it. Copy the backup folder to another disk or cloud storage yourself.

Never run `docker compose down -v` (or `pnpm dc down -v`) unless you mean to delete everything.

**Export.** Settings → Data → Export everything downloads one ZIP: `data.json` (every table as JSON rows, plus the export time and app version), `uploads/` and `logos/`. Only plain files go in: a link or anything else in those folders is skipped. It leaves out the `secret` and `session` tables, each user's password hash and Drizzle's migrations table, so it holds no API keys, tokens or logins. The encryption key (`LANDFALL_SECRET_KEY`) is not in the database, so it isn't in the ZIP either. Export is for reading and moving your data, not restoring; use a backup for that. If your session has expired, the button shows "Your session has expired. Log in again, then export." instead of saving an error file.

## Dependency updates

The code is at [andrefuller/landfallhq](https://github.com/andrefuller/landfallhq). CI runs the checks, the tests, the build and a Docker build on every pull request and on each push to `main`. A push to a branch without a PR isn't checked; open a PR to run it.

The Docker images (`Dockerfile` and `compose.yaml`, by digest) and the CI actions (`.github/workflows/ci.yml`, by commit SHA) are pinned to exact versions so builds are reproducible. Security fixes reach them through **Dependabot** (`.github/dependabot.yml`), which opens weekly PRs:

- **Node image:** one PR a week. It stays on the Node 24 LTS line to match `.nvmrc`, so a new major is a deliberate change made by hand.
- **Gotenberg and ntfy images** (`compose.yaml`, Dependabot's `docker-compose` ecosystem): one PR a week for both, keeping the `-chromium` variant and staying on Gotenberg 8; a new major is a deliberate change.
- **Actions:** one PR a week, including new majors. When one arrives, check its release notes before merging.
- **npm packages:** one PR a week for dev-only packages (tests, lint, build tools), majors included, and one for the app's minor and patch updates. A major update to a package the app ships gets its own PR.

The PRs aren't rebased automatically: `main` requires branches to be up to date, so update each one (`gh pr update-branch`) just before merging it.

Dependabot's PR titles start with a type too (see Releases): `fix(deps)` for what ships in the app, so it counts as a patch, `chore(deps)` for dev-only packages and `ci(deps)` for the actions.

Bumped by hand: the `pnpm@` version in `Dockerfile`, which has to match `packageManager` in `package.json`.

`pnpm-workspace.yaml` overrides drizzle-kit's esbuild (via `@esbuild-kit/core-utils`) to ≥ 0.25, which clears Dependabot alert GHSA-67mh-4wv8-2f99. That esbuild is only used by `pnpm db:generate`, which still works with the override (checked 2026-11-05). Remove the override once drizzle-kit stops depending on `@esbuild-kit`.

## Releases

Version numbers are set by [Release Please](https://github.com/googleapis/release-please) (`.github/workflows/release-please.yml`, `release-please-config.json`, `.release-please-manifest.json`). It reads the titles of the commits merged to `main`, so **every PR title starts with a type** and a colon. A check (`.github/workflows/pr-title.yml`) fails the PR until it does, and a squash merge keeps the title as the commit title.

| Title starts with | Means | Next version |
|---|---|---|
| `feat:` | something new you can use | minor (0.5.0 → 0.6.0) |
| `fix:` | a bug fixed, or wording or a dependency changed | patch (0.5.0 → 0.5.1) |
| `perf:` | faster, same behaviour | patch |
| `feat!:` or `fix!:` | a breaking change (say what in the PR body) | minor while below 1.0 |
| `docs:`, `refactor:`, `test:`, `build:`, `ci:`, `chore:`, `style:` | nothing you'd notice in the app | no release |

A scope is optional: `fix(dol): …`. Only feat, fix, perf and revert lines reach the changelog, worded as the PR title, so write the title for the reader.

**Making a release.** After each merge to `main`, Release Please opens or updates one PR, "chore: release X.Y.Z", which bumps `package.json` and adds the new section to `CHANGELOG.md`. Nothing is released until you merge it. Merging it tags `vX.Y.Z` and publishes the GitHub Release with that section. Then rebuild (`docker compose up -d --build`, or `pnpm dc up -d --build` on a Mac) and the app reports the new version (`/api/version`, the start-up log). To add notes such as upgrade steps, edit the release PR's `CHANGELOG.md` section before merging, or the GitHub Release afterwards.

- Release Please acts with the repo secret `RELEASE_PLEASE_TOKEN`, a fine-grained personal access token, so its release PR gets CI like any other PR. (`main`'s ruleset requires CI's `check`, and GitHub runs no CI for a PR opened with a workflow's own token.) The token is scoped to this repo only, with Contents, Pull requests and Issues set to read and write. When it expires, release runs fail at the Release Please step. Make a new one with the same settings at github.com → Settings → Developer settings → Fine-grained tokens, then run `gh secret set RELEASE_PLEASE_TOKEN --repo andrefuller/landfallhq` and paste it at the prompt. If a release PR's check is ever missing, close and reopen the PR: a reopen by you runs CI too.
- `CHANGELOG.md` is written by Release Please, so Biome leaves it alone (`biome.json`).
- The README's version badge sits between `x-release-please-start-version` and `x-release-please-end` comments, and `README.md` is listed under `extra-files` in `release-please-config.json`, so each release PR bumps the badge with `package.json`. Keep both markers if you edit the badges.
- Releases up to 0.5.0 were tagged by hand, and their notes are on the GitHub Releases page. Of the merges between 0.5.0 and the switch to Release Please, only the few with `feat:` or `fix:` titles appear in `CHANGELOG.md`; the rest had plain titles.
- Repo setting: Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests" must be on, or Release Please can't open its PR.
