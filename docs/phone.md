[← Docs](README.md)

# Use it on your phone

The app port stays on `127.0.0.1`; Tailscale forwards to it over HTTPS, so only devices on your tailnet can reach it.

1. Forward it: `tailscale serve --bg --https=443 http://127.0.0.1:8090`. The app is then at `https://your_machine_name.your_tailnet.ts.net` (`tailscale serve status` shows the address). This sits alongside ntfy's forward on 8443.
2. Let the app accept that address. In `.env`, add it to `ALLOWED_ORIGINS`, comma-separated, exactly as shown: `https://`, no port, no trailing slash.

   ```sh
   ALLOWED_ORIGINS=https://your_machine_name.your_tailnet.ts.net
   ```

   Without it, pages load but every login, save and swipe is refused. Leave `PUBLIC_ORIGIN=http://localhost:8090`: Google's redirect address and calendar event links keep using localhost, so connect Google from the machine running the app.
3. Recreate the app so it reads `.env` (a plain restart doesn't): `docker compose --profile pdf up -d --force-recreate app` (on a Mac, `pnpm dc --profile pdf up -d --force-recreate app`)
4. Let the phone reach port 443 on the machine running the app. In the Tailscale admin console (Access controls), add this grant: `{"src": ["autogroup:member"], "dst": ["autogroup:self"], "ip": ["tcp:443"]}`. It lets your own devices reach each other on that port only. Keep the `tcp:8443` grant if you use ntfy.

## Put it on your home screen

In Safari on the phone, open `https://your_machine_name.your_tailnet.ts.net`, tap **Share**, then **Add to Home Screen** (leave **Open as Web App** on), then **Add**. It opens full screen with the landfallhq icon, and the status bar follows your light or dark theme.

### Logins, errors and dialogs

- **Logins:** the home-screen app and Safari keep separate logins, so log in once in each. A login lasts 30 days from the last time you use it. If it runs out while a page is open, the next save opens the login page, and logging in brings you back to that page.
- **Can't reach the machine:** if the app opens with no signal or the machine asleep, it says "Couldn't load landfallhq." with **Try again** instead of sending you to log in. The login page also says straight away that it can't reach landfallhq.
- **Slow answers:** a page load that gets no answer in 30 seconds stops waiting and shows "The server took too long to answer." Saves and AI work have no such limit.
- **Loading and failed loads:** Today, Pipeline, Contacts, DOL, Offers, Profile and Analytics show **Loading…** until they first load, and a load that fails says so with **Try again**. So do Matches, the recruiter list, the DOL audit, each Settings section and a company's details. The home-screen app has no reload button.
- **Cards that fail to load:** a card on Today or Matches (matches, replies, drafts, unmatched replies, recruiter messages) shows a small "Couldn't load …" line with **Try again** instead of disappearing.
- **Dialogs:** form dialogs (Add contact, Add job, paste a job or thread, offers, DOL entries, profile facts) don't close on a tap outside, so nothing typed is lost. Close them with **Cancel**, the X or Escape. A dialog taller than the screen scrolls.

## Share a job from Safari (iPhone Shortcut)

IPhone doesn't let web apps join the share menu, so a Shortcut does it. Sharing a page opens the paste-a-job flow in Safari with the link filled in, and it starts reading straight away. If you're logged out, you log in and land back in the same flow.

1. In the **Shortcuts** app, tap **+** and name the shortcut `landfallhq`. That name is what the share menu shows.
2. Turn on **Show in Share Sheet**. It's under **Details**: tap the **ⓘ** in the editor's bottom bar (next to Share and Play), or go back to your shortcuts, press and hold the `landfallhq` tile and pick **Details**.
3. In the editor, the first block now reads "Receive … from Share Sheet". Tap its input types and keep only **URLs** and **Safari web pages** (untick everything else, Apps included). Set **If there's no input** to **Stop and respond**.
4. Add **URL Encode** and set its input to **Shortcut Input** (if it says Safari web page, tap it and pick **URL**). Leave it on **Encode**.
5. Add **URL** and type `https://your_machine_name.your_tailnet.ts.net/share?url=`, then put **URL Encoded Text** right after the `=`. Nothing may sit between them: a space or a line break there makes the Shortcut open `…/share?url=` with no link, and you land on Today.
6. Add **Open URLs**. Its input is the URL from step 5.
7. Try it: on a job page in Safari, tap **Share**, scroll the actions and tap **landfallhq**. To pin it near the top, tap **Edit Actions** and add it to Favorites.

If you land on Today instead of the paste flow, add **Quick Look** between the URL and Open URLs blocks and share again: it shows the address the Shortcut built, and the link should follow `url=` directly. Remove Quick Look once it works.

**Pages that can't be read:** when a page states its posting for search engines (a schema.org JobPosting, written as JSON-LD, structured data inside the page), the app reads that instead of the page's text: title, company, location, employment type, salary, date posted and the description, without the page's menus. This also covers pages built by JavaScript (Ashby, for one), which have almost no text of their own. A page that lists several postings uses the one for its own address, or none. Otherwise the app reads the page's text. Either goes to the AI as untrusted page content. If a page has neither (LinkedIn blocks reading), the flow asks you to paste the job text, with the link kept as the source. Pasting the same link on that machine behaves the same way, so try that to tell a site problem from a Shortcut problem.

Android doesn't need the Shortcut: install the app from Chrome, and **landfallhq** appears in the share menu (the app registers `/share` as a share target).
