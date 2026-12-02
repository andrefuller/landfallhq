[← Docs](README.md)

# Security and privacy

How landfallhq limits who can reach it, protects your saved secrets, and keeps outside text from steering the AI. To report a security problem, see [SECURITY.md](../SECURITY.md).

## Who can reach the app

The app port is published on `127.0.0.1` only. Reach it from other devices through Tailscale, never by opening the port.

Over Tailscale HTTPS, list `https://your_machine_name.your_tailnet.ts.net` in `ALLOWED_ORIGINS` (see [Use it on your phone](phone.md)). On a machine reached only over Tailscale, such as an always-on PC, set `PUBLIC_ORIGIN=https://your_machine_name.your_tailnet.ts.net` instead, and add `ALLOWED_ORIGINS=http://localhost:8090` if you also use it locally.

A request that changes data is refused unless it comes from a listed origin. Over HTTPS, cookies get the `Secure` flag, and responses get HTTP Strict Transport Security (HSTS), which tells the browser to use HTTPS from then on.

## Your account

The single account is created once: in the browser on first run, with the one-time setup code from the app's log, or with `landfall user:create`. After that, setup is closed.

## The encryption key

`LANDFALL_SECRET_KEY` encrypts saved secrets: API keys and Gmail access. Keep a copy of it in a password manager. **Don't regenerate it** once secrets are saved, or they become unreadable.

- **On a Mac:** the key can live in your login Keychain (service `landfallhq`), which is locked with your Mac password. A copied disk or backup then doesn't include a usable key, even with FileVault off.
- **Everywhere else:** the key lives in `.env`, which a copied project folder includes, so keep `.env` private.

Anyone logged in to your computer as you can read the key, and `docker inspect` shows it while the container runs. The rest of the database (jobs, contacts, the DOL log) isn't encrypted; only disk encryption (FileVault, BitLocker or LUKS) covers it.

## Outside text in AI prompts

Text from outside the app (job postings, company details, pasted questions, threads and resumes) reaches AI prompts only inside `untrusted_*` tags. Job titles and company names are wrapped with the posting.

Inside that text, any `<` that would start such a tag is replaced with `‹`, whether it opens or closes the tag and in any case or spacing. The text therefore can't close its wrapper and pass itself off as instructions.

## Content Security Policy

The Content Security Policy (CSP) tells the browser which scripts and styles a page may load. landfallhq allows only its own scripts and stylesheets.

The one exception is a fresh random `style-src` nonce on each HTML page, sent in `<meta name="csp-nonce">`, so Radix's dialog scroll lock can add its single `<style>` tag. Any other inline `<style>` is blocked, and API and asset responses carry no nonce.
