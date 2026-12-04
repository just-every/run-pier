# Run Pier locally

Start Pier from nothing with one line, `npx -y @runeditrun/rer dev just-every/run-pier` (set up only: `npx -y @runeditrun/rer setup just-every/run-pier`; without Node: `curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-pier`). Pier uses the exact published package, with no checkout-local CLI copy.

## From a Git checkout

Use Node 22.20.0 and pnpm 10.12.4. From the existing checkout, bootstrap the published CLI pinned in `package.json`. This installs the checkout's frozen dependencies without cloning a second copy.

```sh
npx -y @runeditrun/rer@0.2.191 install
export PATH="$PWD/node_modules/.bin:$PATH"
rer setup --owner-email owner@example.test --non-interactive
rer dev --detach
```

Use `owner@example.test` for a disposable local installation or substitute your owner email. Setup claims that owner on the local Worker and stops its temporary server. Open the private `RER_OPEN` link from `rer dev` on this computer. The one-click entry opens the inventory workspace at `/app`. If you land on `/setup` with a confirmation form, confirm the owner shown. At `/`, Pier serves the company’s published wholesale page or the Base Lobby. To sign in again, rerun `rer dev` for the private link. Local mail is suppressed. `rer dev --stop` stops the server.

If rer's pnpm download fails on a managed machine, install the pinned tools to a writable prefix and retry the checkout commands. npm can use the registry configured for that shell.

```sh
npm install --prefix "$HOME/.local/pier-toolchain" --no-save node@22.20.0 pnpm@10.12.4
export PATH="$HOME/.local/pier-toolchain/node_modules/.bin:$PATH"
```

In shells with an HTTP proxy, bypass it for local calls. Set this before setup and dev:

```sh
export NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-${no_proxy:-}}"
export no_proxy="$NO_PROXY"
```

The first page render can take a few minutes. Wait for the ready event or printed open URL before opening the app. For a headless check, request `/health` at the reported origin and look for `"status":"ok"`. Keep the output of `rer dev --json` private too.

Use a reaping init in Linux containers you control, such as Docker's `--init`. On a container whose init leaves exited processes behind, the pinned CLI can return **Your application is running locally failed (Error)** while stopping the temporary setup Worker, after reporting **First owner claimed**. Start `rer dev --detach` in the same checkout and check `/health` and owner entry. If the owner claim did not complete, rerun setup with the same owner before dev.

Node 22.20.0 and pnpm 10.12.4 are pinned. Local D1 data persists under `.wrangler/state`. Private settings, native sessions, dev credentials and installer state are excluded from Git. Setup preserves the saved owner and data. Missing noninteractive answers are reported by manifest field name; pass a private mode-0600 JSON answer file with `rer setup --answers PATH --non-interactive`.

Use `rer describe`, `rer doctor` and `rer check` for command effects, environment diagnostics and structural validation. `rer build` emits the production Worker; `rer verify` runs the declared acceptance wall. Stop preview with `rer preview --stop` before export/reset. `rer export --output exports/pier.rer` captures the supported complete installation; `rer import --input exports/pier.rer --yes` restores to an empty destination running the same Pier release (commit) that made the archive. Follow OPERATIONS.md for native identity re-entry and reconciliation. `rer reset --yes` is destructive and removes the declared local data/settings. Nothing here grants deployment or supplier-send authority.

To deploy without email, use `MAIL_PROVIDER=none` and sign in as the owner with `rer signin` from the deploying checkout. The hosting guide also covers providers for sign-in emails and daily dispatch summaries. [Put Pier online](docs/hosting.md)

## Verify a change

Run `rer check` for checkout structure. In a fresh checkout, run `rer build` before `pnpm run typecheck` so the build generates the TanStack route tree. Run a touched API file directly, for example `node --test tests/api/catalogue.test.mjs`, or use `pnpm run test:api` for the full API suite. Browser tests use `node tests/browser/run.mjs catalogue.spec.ts` (install Chromium with `pnpm exec playwright install chromium` if the runner has no browser). `rer verify` runs the full local verification wall declared in `package.json`.

The full API suite reads a pinned Pantry source fixture from GitHub. For a local-only run, set `PANTRY_SOURCE` to an authorized copy of that source or run the focused Pier tests listed above.

## Recover a stopped setup

Run `rer setup` from the same Pier folder to resume setup and migrations. For unattended setup, pass your owner address again with `rer setup --owner-email you@example.com --non-interactive`. If setup says it cannot save Pier’s appearance because the checkout is read-only, run the command it prints: `chmod u+w src/branding.json && rer setup --owner-email you@example.com --non-interactive` (with your original owner address). If the disk is full, free space first and run the printed setup command again. Do not delete the local database to repair an installation.
