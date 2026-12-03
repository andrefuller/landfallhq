# Contributing to landfallhq

Thanks for helping. This page covers what fits the project, how to run it from source, and what a pull request needs. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## What fits

landfallhq is a single-user, self-hosted job search app. Changes fit best when they keep to its rules:

- **One person, one machine:** no accounts for other people, no hosted service.
- **AI proposes, code checks, you decide:** AI text must trace back to profile facts, and status changes, DOL entries and applications wait for the user.
- **The app never sends mail:** it writes Gmail drafts only.
- **Data stays local:** each AI task sends only what it needs, to the provider the user picked.

For anything bigger than a fix, open a [feature request](https://github.com/andrefuller/landfallhq/issues/new/choose) first, so we can agree on the shape before you build it.

Found a security problem? Don't open an issue or a PR: report it privately, as [SECURITY.md](SECURITY.md) describes.

## Run it from source

You need Node 24 or later, pnpm and Git. [Development](docs/development.md) lists every command and the code layout.

On a Mac, the encryption key lives in the Keychain:

```sh
pnpm install
cp .env.example .env && scripts/key init
pnpm dev
```

On Linux, or Windows with WSL, there's no Keychain. Put a key in `.env` (see [Install and run](docs/install.md)), then export it before `pnpm dev`:

```sh
pnpm install
cp .env.example .env   # then paste a key after LANDFALL_SECRET_KEY=
set -a; . ./.env; set +a
pnpm dev
```

`pnpm dev` serves the app at <http://localhost:5173>, with the API on port 8090. The server log prints a setup code for the first account.

## Make a change

1. Branch from `main`, and keep one change per pull request.
2. Add or update a test for any change in behavior. Tests and docs use made-up people and companies, never real names, email addresses or keys.
3. Update the guide in `docs/` when the change affects what a user sees or sets up.
4. Change the database only through a new migration: edit `src/server/db/schema.ts`, then run `pnpm db:generate`.
5. Run all four checks before you push:

   ```sh
   pnpm check && pnpm typecheck && TZ=UTC pnpm test && pnpm build
   ```

## Open a pull request

- **Title:** start it with a type and a colon, like `feat: …`, `fix: …` or `chore: …`. A check enforces it, and Release Please builds the changelog and the version number from it: `feat:` makes a minor release, `fix:` a patch, and `chore:` none.
- **Description:** the template asks what changes and how you checked it.
- **Checks:** CI runs the same four checks plus a Docker build, and `main` only accepts a branch that's up to date with it.

Pull requests are squash-merged, so the title becomes the commit message on `main`.

## License

landfallhq is licensed under the [GNU Affero General Public License v3.0](LICENSE). By opening a pull request, you agree that your contribution is licensed the same way.
