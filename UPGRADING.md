# Upgrade an adapted Pier checkout

Use a Git release tag as the upstream boundary and retain the exact company commit that produced each installation backup. Pier ships ordinary Git source, applied D1 migrations and a generated edition source lock. The local installation is persistent state alongside that source.

## Rehearse with a copy of your data

1. Check `git status --short`. Commit the intended company source changes and record `git rev-parse HEAD`, the owner address and the existing release tag. Local setup answers and generated appearance need special care. `rer setup` writes the tracked `src/branding.json`; either commit that intentional company change and refresh the source lock, or save the answers privately, return the tracked file to its committed version and reapply the answers when setting up a new checkout. Do not commit the private answers or runtime files.
2. Stop serving and make a `rer export` archive. Record its SHA-256 and keep it outside the rehearsal checkout. Follow [Backup and restore](OPERATIONS.md#backup-and-restore) to restore it into a fresh checkout at the **company commit that made it**. Check the data and fresh owner access there before testing migration. Leave the original installation available for rollback.
3. Fetch the next release from the Pier remote. Read its `RELEASE.json` and inspect the delta from the last adopted tag. For example, with `upstream` pointing at Pier:

   ```sh
   git fetch upstream tag v0.1.3
   git diff --stat v0.1.2 v0.1.3
   git show v0.1.3:RELEASE.json
   git switch -c rehearse/pier-0.1.3
   git merge --no-ff --no-commit v0.1.3
   ```

4. Resolve source conflicts before starting the application. Company files under `examples/<business>/` and database-backed settings have no corresponding upstream source hunks. Treat conflicts in code, dependency pins or operation manifests as real changes to review. Keep the incoming release's coherent dependency pins unless the company deliberately supports another set. Never change or renumber a migration already applied to the company database. If an added upstream migration collides with a company migration already applied, stop before setup and plan a migration transition that retains both histories. If `sources.lock.json` conflicts, start with the incoming lock and resolve the actual source and recipe first. Then regenerate the contract views and lock from the merged checkout. For a merge:

   ```sh
   git checkout --theirs -- sources.lock.json # only if this file conflicts
   ```

   Stage resolved source before locking. Add any intended new company files explicitly.

   ```sh
   node src/base/contract-docs.mjs write
   git add -u
   node scripts/edition-authoring/cli.mjs lock
   node scripts/edition-authoring/cli.mjs check
   ```

   Inspect the staged files and stage the refreshed lock and its retained snapshots before committing. If the merge is wrong, `git merge --abort` returns to the clean pre-merge checkout.
5. Run `rer install` and `rer setup --owner-email you@example.com --non-interactive` on the rehearsal checkout's restored database. Use the retained owner address. Run `rer check`, `rer verify` and `rer dev`. Compare the owner JSON exports from before and after, allowing for timestamps and documented restore normalization. Check balances, reservations, customer documents, company settings, scoped staff access and one new transaction. Restore suspends staff and external authority. Reauthorize rehearsal staff explicitly and keep external connections paused.
6. Once the rehearsal passes, take a new backup at the original commit and stop writes for the real upgrade. Adopt the tested source, apply migrations through setup and repeat reconciliation before reopening access. For rollback, use a fresh checkout of the old company commit and its pre-upgrade archive. An upgraded database has newer migration history, and rolling its source back alone leaves that history in place. Keep post-upgrade writes for explicit reconciliation if you have to roll back after reopening.

Restoring at the source revision first proves rollback and gives you a database for rehearsing an in-place upgrade. A direct restore into a newer empty checkout can also work when the installer matches the recorded migration history and verifies the later changes as compatible. If it refuses a migration or schema mismatch, keep the archive, use the recorded company commit in a separate fresh checkout, then upgrade the restored database in place. The native CSV cutover kit carries opening data into another system.

## Release example

The 0.1.2 → 0.1.3 release adds five migrations, 0024 through 0028. The Juniper rehearsal merged its isolated example profile and intentional `src/branding.json` edit cleanly. A separate rehearsal that also changed the company build version on the same `package.json` line produced a content conflict. The owner’s purchase rules, typed catalogue definitions and versioned customer templates came from D1. A direct import of that archive into an empty 0.1.3 checkout also passed the installer’s migration checks. [Juniper Legal example](examples/juniper-legal/README.md)
