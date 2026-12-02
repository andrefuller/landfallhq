# Security policy

## Report a vulnerability

Please report security problems privately. Don't open a public issue.

Use **Report a vulnerability** on this repository's [Security tab](https://github.com/andrefuller/landfallhq/security/advisories/new). Include what you found, how to reproduce it, and the version (Settings → General shows it).

## Supported versions

Only the latest release gets fixes. Update with `git pull` and `docker compose up -d --build`; see [Operations](docs/operations.md).

## How landfallhq is meant to run

landfallhq is single-user and self-hosted. Its port is published on `127.0.0.1` only, and other devices reach it over Tailscale. Opening the port to the internet is not supported. [Security and privacy](docs/security.md) explains how the app protects your data.
