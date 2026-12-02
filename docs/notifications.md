[← Docs](README.md)

# Notifications (ntfy)

Phone reminders go through a self-hosted ntfy server in the Compose `notify` profile. It is off until you start it.

**What is sent.** Interview reminders go out the evening before and again before the start. Each interview can override the defaults: its form has **Reminders**. Today shows tomorrow's interviews. When the current week is still short of the DOL activity target, a Thursday 18:00 push says how many more are needed. Pick the times and the day in Settings → Notifications.

**Set up (once).**

1. Put the address your phone will use in `.env` as `NTFY_BASE_URL`, for example `https://your_machine_name.your_tailnet.ts.net:8443`. Do this first: ntfy won't start without it, because upstream wake-ups are on.
2. Start it: `docker compose --profile notify up -d ntfy` (on a Mac, `pnpm dc --profile notify up -d ntfy`)
3. Create two users. Each command asks for a password. (On a Mac, start each `docker compose` below with `pnpm dc` instead.)

```sh
docker compose --profile notify exec ntfy ntfy user add app
docker compose --profile notify exec ntfy ntfy user add phone
docker compose --profile notify exec ntfy ntfy access app landfallhq rw
docker compose --profile notify exec ntfy ntfy access phone landfallhq read-only
docker compose --profile notify exec ntfy ntfy token add app
```

`landfallhq` is the topic; use any name you like, as long as it matches Settings. Access starts as deny-all, so each user sees only what you grant. The last command prints a token (`tk_...`).

4. In Settings → Notifications, enter the topic and paste the token, then use **Send test**. The app talks to ntfy inside Docker (`NTFY_URL=http://ntfy:80`, set in `compose.yaml`). Unset means pushes are skipped. The request refuses redirects, so the token is only ever sent to that address.
5. Let your phone reach ntfy over Tailscale: `tailscale serve --bg --https=8443 http://127.0.0.1:2586`. In the ntfy iPhone app, add that server with the `phone` user and subscribe to the topic.
   - The server address must match `NTFY_BASE_URL` exactly (`https://`, the name and `:8443`), or iPhone pushes arrive late.
   - The tailnet's access rules must let the phone connect to the machine running the app. If Safari on the phone times out on `https://your_machine_name.your_tailnet.ts.net:8443/v1/health` while it works on the machine running the app, add this grant in the Tailscale admin console (Access controls): `{"src": ["autogroup:member"], "dst": ["autogroup:self"], "ip": ["tcp:8443"]}`. It lets your own devices reach each other on that port only.

**What leaves the machine.** For iPhone wake-ups, ntfy.sh sees a hash of the topic and the message ID, never the text. The text goes only from the app to your own ntfy, and from there to your phone over Tailscale.

**Stop it.** `docker compose --profile notify stop ntfy`. When you take everything down, use `docker compose --profile notify down`, since a plain `docker compose down` leaves a running ntfy behind. Pushes are skipped while it is stopped.

**Always on.** Set `COMPOSE_PROFILES=pdf,notify` in `.env` and `docker compose up -d` starts Gotenberg and ntfy with the app. Leave out `pdf` if you only want ntfy.
