# Pier: agent instructions

Pier is a Run Edit Run seed at just-every/run-pier with the run site run-pier.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Work on Pier

Read [ACCEPTANCE.md](ACCEPTANCE.md), [OPERATIONS.md](OPERATIONS.md) and
[IMPORT.md](IMPORT.md) alongside the contract. Record local, hosted, provider
and physical stock evidence according to the acceptance criteria.

Supply `APP_NAME`, `PRIMARY_COLOR` and `OWNER_EMAIL` in the private setup
answers. An optional company object initializes the wholesale page at `/`
and the signed-in workbench at `/app`. Use only approved public introduction,
offering names and contact details. Owners can edit or unpublish the page in
Settings. See [Adapt a Pier checkout](docs/adapting.md).

Pier's catalogue id is `pier`. The agent scope is `pier:read`. The two tools
and their clause ids are in `agent-surface.json` and [Agent access](docs/agents.md). Regenerate that guide with
`node scripts/agent-docs.mjs` when the manifest changes.
Keep Pier's native role, warehouse, cost and price rules on every door.
Agents may prepare proposals under current grants. Exact human approval
governs stock and money effects and approved supplier or customer messages.

Keep stock empty on first run. Movements are append-only and quantities are
exact decimals. Admit writes atomically against the current native actor and
edition role. Once used, item units, pack conversions and location kinds are
immutable. Use the reviewed CSV workflow at `/app/import` for opening stock
and preserve source rows, reservations and reconciliation evidence.

Run the affected authenticated Worker and D1 journeys and keep the test count
within `test-budget.json`. Use [DEMO.md](DEMO.md) for synthetic stock isolated
from company installations.

Lander-Regenerate: node src/base/contract-docs.mjs write
