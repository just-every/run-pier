# Backup and restore

A Pier backup is one archive file holding the whole installation: items, stock, every movement, orders, purchases, receipts, counts, imports with their original files, approvals and the command journal.

## Make a backup

Stop Pier first so nothing changes while the archive is written, then export:

```sh
rer dev --stop
rer export --output exports/pier.rer
```

Keep the archive somewhere safe and private; it holds your business records. It does not contain passwords, sign-in sessions, tokens or private settings.

Record the exact commit with `git rev-parse HEAD` and the archive checksum. Use that company checkout revision to rehearse rollback, then upgrade the restored database. Direct import into a newer checkout requires compatible migration history, checked by the installer. Keep setup appearance inputs and company source alongside the archive. See [Upgrade an adapted checkout](../UPGRADING.md).

## Restore it

Restore only into an empty installation. On the same checkout, reset it first:

```sh
rer reset --yes
rer import --input exports/pier.rer --yes
rer setup --owner-email you@example.com
rer dev
```

`rer reset --yes` deletes this computer's Pier records and settings, so make sure your archive is complete before running it.

To restore on another computer, clone Pier, check out the release that made the archive, then:

```sh
rer install
install -d -m 700 .rer/recovery
install -m 600 /absolute/private/path/pier.rer .rer/recovery/pier.rer
rer import --input .rer/recovery/pier.rer --yes
rer setup --owner-email you@example.com --non-interactive
rer dev
```

Replace `you@example.com` with your owner email. At a terminal, bare `rer setup` can ask for it; scripts must supply it explicitly. Reconnect Pantry, Stall and other providers after restore because archives exclude their credentials. Books shows a missing credential immediately.

After restoring, sign in again as the owner with a fresh session (see [Getting started](getting-started.md#sign-in-again)). People, roles and approvals come back as history. Staff start inactive with viewer role evidence. After verifying their authenticator, the restored owner uses **Reactivate operator** in Security, then assigns each person’s current role in Activity. If the owner had enrolled before backup, recover that factor and enroll again first.

## Check before you carry on

Before taking new orders, look over balances, reservations, the remaining quantities on open orders and purchase orders, links in Activity and the retained import files. A database restore cannot bring back goods that were physically dispatched: Pier's records describe the moment of the backup.

## Transfer records to another system

On Imports, **Export business records (JSON)** downloads the readable business records and **Export native cutover kit (JSON with CSV files)** downloads opening data, open documents and cutoff metadata. Each entry in its `files` array holds one CSV as `csv`. Use the installation archive for restoring Pier, and the native kit for a reviewed cutover.
