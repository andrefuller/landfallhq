[← Docs](README.md)

# Install and run

Start LandfallHQ with Docker, create your account, keep the encryption key in the macOS Keychain if you want, and add the PDF service.

## First run (Linux and Windows)

Requires [Docker](https://docs.docker.com/get-started/get-docker/) with Compose, and Git. These steps work on Linux and Windows (PowerShell or cmd); Mac users see below.

1. Get the code and go into the folder:

   ```sh
   git clone https://github.com/andrefuller/LandfallHQ.git
   cd LandfallHQ
   ```

2. Copy the example settings file. On Linux: `cp .env.example .env`. On Windows: `copy .env.example .env`.

3. Make your encryption key. It protects the API keys and Gmail access you save in the app:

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

   Look for the line `LandfallHQ: no account yet. Open http://localhost:8090/login and enter setup code ABCD-2345`. If the line isn't there yet, wait a few seconds and run it again; if there are several, use the last one.

6. Open <http://localhost:8090>, fill in the "Create your account" form with that setup code, then go to **Pipeline → Add job** and add your first job.

Run every later Compose command the same way, for example `docker compose ps`, `docker compose logs -f` and `docker compose down`. Compose refuses to run without the key, so a missing key stops you instead of starting a keyless app.

To create the account on the command line instead, run `docker compose exec app landfall user:create --username your_username`. The account is created once; after that, setup is closed.

Reset a forgotten password with `docker compose exec app landfall user:reset-password --username your_username` (on a Mac: `pnpm dc exec app landfall user:reset-password --username your_username`).

## On a Mac: keep the key in the Keychain

Instead of putting the key in `.env`, a Mac can keep it in the login Keychain, where it is locked with your Mac password and isn't in any copy of the project folder.

```sh
cp .env.example .env
scripts/key init                 # one time: create the encryption key in your macOS Keychain
pnpm dc up -d --build            # pnpm dc = scripts/key run docker compose
pnpm dc logs app                 # the setup code is in here
open http://localhost:8090
```

Leave `LANDFALL_SECRET_KEY` empty in `.env`. Then use `pnpm dc` in place of `docker compose` for every command, including `logs app`, for example `pnpm dc ps`, `pnpm dc logs -f`, `pnpm dc down`. Compose refuses to run without the key, so a plain `docker compose up` can't silently replace the running app with a keyless one.

`pnpm dc` also stamps the current git commit into the image (with `-dirty` if you have uncommitted changes). Settings → General shows it next to the version from `package.json`, and so does the first log line, so you can tell which build is running.

`landfall user:create` is the alternative to the browser form: `pnpm dc exec app landfall user:create --username your_username`.

## PDF service (Gotenberg)

Resume and cover letter PDFs are made by headless Chromium in its own Gotenberg container, never inside the app image. Without it, the app falls back to Print → Save as PDF and upload ([details](guide/tailoring.md#resume-pdfs)).

- **Always on:** set `COMPOSE_PROFILES=pdf` in `.env` and `docker compose up -d` starts Gotenberg with the app.
- **On demand:** the `gotenberg` service is in the Compose `pdf` profile, so `docker compose up` doesn't start it. Start it with `docker compose --profile pdf up -d gotenberg` before making PDFs and stop it with `docker compose --profile pdf stop gotenberg` afterwards. On a Mac, `pnpm pdf:up` and `pnpm pdf:down` do this through `pnpm dc`. With Gotenberg running, take everything down with `docker compose --profile pdf down` (on a Mac, run `pnpm pdf:down` before `pnpm dc down`, or use `pnpm dc --profile pdf down`), since a running Gotenberg holds the `pdf` network that a plain `down` tries to remove.

## Optional add-ons

- [Phone access](phone.md) over Tailscale, and the iPhone share Shortcut
- [Google](google.md): Gmail and Calendar
- [Notifications](notifications.md) with ntfy
- [AI providers](guide/ai.md), including Ollama for local models
