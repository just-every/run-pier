# Run Pier locally

Start Pier from nothing with one line, `npx -y @runeditrun/rer dev just-every/run-pier` (set up only: `npx -y @runeditrun/rer setup just-every/run-pier`; without Node: `curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-pier`). Pier uses the exact published package, with no checkout-local CLI copy.

For your own owner mailbox, run `npx -y @runeditrun/rer install just-every/run-pier`, then `rer setup --owner-email you@example.com` and `rer dev` from the checkout. Complete native owner setup at `/setup`; `/app` is the inventory workspace and `/` is the Base Lobby. Open the printed private sign-in URL on this computer. To sign in again later, run `rer dev` again and open its fresh link: it signs you in with one click. Local mail is suppressed silently; no mail or provider account is needed locally. `rer dev --stop` stops the owned server.

Node 22.20.0 and pnpm 10.12.4 are pinned. Local D1 data persists under `.wrangler/state`. Private settings, native sessions, dev credentials and installer state are excluded from Git. Setup preserves the saved owner and data. Missing noninteractive answers are reported by manifest field name; pass a private mode-0600 JSON answer file with `rer setup --answers PATH --non-interactive`.

Use `rer describe`, `rer doctor` and `rer check` for command effects, environment diagnostics and structural validation. `rer build` emits the production Worker; `rer verify` runs the declared acceptance wall. Stop preview with `rer preview --stop` before export/reset. `rer export --output exports/pier.rer` captures the supported complete installation; `rer import --input exports/pier.rer --yes` restores to an empty destination running the same Pier release (commit) that made the archive. Follow OPERATIONS.md for native identity re-entry and reconciliation. `rer reset --yes` is destructive and removes the declared local data/settings. Nothing here grants deployment or supplier-send authority.

To deploy without email, use `MAIL_PROVIDER=none` and sign in as the owner with `rer signin` from the deploying checkout. The hosting guide also covers providers for sign-in emails and daily dispatch summaries. [Put Pier online](docs/hosting.md)

## Run an existing checkout

Open a shell at the checkout root. Use Node 22.20.0 and the published CLI version pinned in `package.json`. The first command installs the locked dependencies, including the pinned `rer` executable in the checkout's `node_modules/.bin`.

```sh
npx -y @runeditrun/rer@0.2.134 install
export PATH="$PWD/node_modules/.bin:$PATH"
rer setup --owner-email owner@example.test --non-interactive
rer dev --detach --non-interactive
```

Use your own address for a real installation. The example address is for a private, throwaway local checkout. Unattended setup requires an owner email even though no local mail is sent. It applies migrations and claims the owner on a temporary server. Wait for setup to exit before starting dev. On a successful first run, `RER_READY` gives the local server origin and the private `RER_OPEN` link signs you in. Open the Lobby at `/` or the workspace at `/app`, and stop it with `rer dev --stop`.

If the CLI cannot fetch pnpm through its own downloader, install the pinned version through npm, put it on PATH, and retry the install in the same shell:

```sh
PIER_TOOLS="$(mktemp -d)"
npm install --prefix "$PIER_TOOLS" --no-save pnpm@10.12.4
export PATH="$PIER_TOOLS/node_modules/.bin:$PATH"
npx -y @runeditrun/rer@0.2.134 install
```

`rer dev` verifies the owner link with headless Chromium, including on a machine without a desktop. A first browser download can delay `RER_READY` after the Worker starts listening. Use `rer doctor` to check tool versions and the browser cache, and `pnpm exec playwright install chromium-headless-shell` to provision this checkout's browser explicitly. If `rer doctor` resolves Playwright outside the checkout because the container exports `NODE_PATH`, unset `NODE_PATH` in the Pier shell so RER uses Pier's pinned browser. Open the private `RER_OPEN` link once before visiting the local sign-in page in that browser. Keep the link and raw setup and dev logs private.

## Recover a stopped setup

Run `rer setup` from the same Pier folder to resume setup and migrations. For unattended setup, pass your owner address again with `rer setup --owner-email you@example.com --non-interactive`. If setup says it cannot save Pier’s appearance because the checkout is read-only, run the command it prints: `chmod u+w src/branding.json && rer setup --owner-email you@example.com --non-interactive` (with your original owner address). If the disk is full, free space first and run the printed setup command again. Do not delete the local database to repair an installation.

On Linux, use a container with an init that reaps exited child processes, such as Docker's `--init` option. In a container without one, the temporary Worker can exit after **First owner claimed** while setup reports **Your application is running locally failed (Error)** during teardown. Resume with the same owner and data under a reaper. If Tini is installed in an existing container, use `tini -s -- rer setup --owner-email owner@example.test --non-interactive` with the original owner address. For a background dev server, keep the reaper alive until after `rer dev --stop`.
