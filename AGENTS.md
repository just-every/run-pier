# Working on Pier

## Launch for review

When asked to launch, run or review this app as it is (a local look; nothing is
being set up for a company), run these two lines from the checkout root
(the second with the version the first prints) and nothing else:

```sh
npm view @runeditrun/rer time dist-tags --json | node -e 'const p=JSON.parse(require("fs").readFileSync(0)),t=p.time,l=t[p["dist-tags"].latest];console.log(Object.keys(t).filter(v=>/^\d+\.\d+\.\d+$/.test(v)&&t[v]<=l&&Date.now()-Date.parse(t[v])>=6e5).sort((a,b)=>t[a]<t[b]?-1:1).pop())'
npx -y --cache .rer-home/npm @runeditrun/rer@VERSION dev
```

- It installs and sets up a fresh checkout by itself and prints progress; a
  first launch can take several minutes. Give the shell tool at least 10
  minutes. If the tool times out, run the same `rer dev` again: it resumes.
- Never run install, setup, reset or deploy for a review launch, and never ask
  for an email, port, password or answers file. These rules cover review
  launches only, not setting the seed up for a company.
- Give the owner the `RER_READY` address and the `RER_OPEN` link, and ask
  nothing. `RER_OPEN` is a credential: share it only with the owner, in this
  chat. Independently authored apps use their own declared sign-in flow.
- Stop the app with `rer dev --stop`. If a start is refused, the message names
  the cause and the next command: run that command.

Never install `rer` or change PATH for this. Every `rer` in this file means
`npx -y --cache .rer-home/npm @runeditrun/rer@VERSION`, run from the project folder (Node 22 or later;
with none, that is your first fix), so `rer dev` is that line followed by `dev`.
`VERSION` is one rer version for the whole session: the newest npm has listed for at least
10 minutes (for minutes after each publish, `@latest` can name a version npm cannot install yet).
Print it once with the first line of the launch block and write that number into every
command, as rer's own messages do.
A person who wants a bare `rer` can run `npx -y @runeditrun/rer cli install` themselves.

Read [CONTRACT.md](CONTRACT.md), [ACCEPTANCE.md](ACCEPTANCE.md), [OPERATIONS.md](OPERATIONS.md) and [IMPORT.md](IMPORT.md) before changing product behavior. Keep the twelve first-release journeys aligned with CONTRACT.md. Requirements are not proof: mark a status **LOCAL PROVEN** only after its named evidence exists, and keep hosted, provider, legal and physical-stock boundaries separate.

For an existing or headless checkout, start with [Run Pier locally](RUN-LOCALLY.md#from-a-git-checkout). For a business adaptation, [Adapt a Pier checkout](docs/adapting.md) shows the built-in branding, document, catalogue and routing controls.

Use the exact published `@runeditrun/rer` package pinned in this checkout’s `package.json`. The edition source selections are in `edition.json` and `sources.lock.json`. `base-copies.json` records the revision of each Base copy. Public commands use bare verbs such as `rer install`, `rer setup`, `rer dev`, `rer build`, `rer verify`, `rer check`, `rer describe`, `rer export`, `rer import`, `rer reset --yes` and `rer deploy`. Do not add a local CLI copy or restore removed command paths.

Pier owns stock definitions, append-only movements, hard reservations, purchase and fulfilment documents, counts, migration review and its complete interface. Keep those responsibilities in their domain modules. Start local business state empty; never add seeded stock, fake providers, fallback balances or mock application behavior. The one exception is the demo ([DEMO.md](DEMO.md)): `src/demo.ts` fills a throwaway `RER_DEMO=1` runtime through Pier's own commands, and `rer deploy` refuses `RER_DEMO`.

The native CSV kit has six established kinds and an optional seventh `reservations` kind. Alongside `orders.csv`, the optional file preserves exact open-order allocations by bin, including an explicit zero row for a fully backordered line; an allocation-bearing batch includes every line of each affected order. Without that file, the six-kind import keeps its existing hard-reservation behavior. This is a native shape, not a provider adapter.

Every write must check the current native session actor and edition role inside atomic SQL admission. A company's agent at `/mcp` has no session: `src/pier/agent-authority.ts` checks its agent, credential and door in the same place, beside its sponsor's current role. Keep exact decimal quantities, durable command identities and append-only movement history. A failed admission must leave no stock, reservation, document or successful command-result write. Once referenced by movements, counts, supplier terms, sales orders or purchase orders, an item's base unit and pack conversion are immutable; create a new SKU to change them. Once movements or counts reference a location, its bin/transit kind is immutable. Agents prepare evidence-backed proposals; current human authority approves exact versions. Agents do not approve themselves. The agent edition role does not post stock; an agent at `/mcp` runs its sponsor's ordinary commands, and the company's policy decides which of them wait for a person (docs/agent-access.md). Supplier and customer messages require exact human approval or the bounded human policies described in docs/replenishment.md.

Exercise meaningful stock journeys through authenticated HTTP in the real Worker with D1. For focused API changes, use `pnpm run test:api`; run `rer verify` for the declared verification wall when authorized and feasible. API success alone does not establish the complete UI, hosted, provider or physical acceptance. Record UI inspection separately and retain every outstanding boundary in ACCEPTANCE.md.

Protect dirty work and source evidence. Keep private credentials and token-bearing URLs out of output and public-ready documents. Do not place private evidence logs or personal email addresses in this checkout. Stop every server or watcher you start. Do not deploy or send supplier messages without explicit authority.

The installed root is Base's Lobby at `/`. The public run site (`rer build --site`: `src/site/`, `docs/site.json`) carries the homepage, `/run` and the docs rendered from the repository's Markdown. Keep all journeys usable on desktop and mobile. Product and operations commands in user-facing docs use the shared `rer` verbs.

## Lander-Regenerate

CONTRACT.md is the only acceptance text and status source; ACCEPTANCE.md, docs/CLAIMS.md and the Status counts are generated from it. After a rebase or any contract change, regenerate the contract documents, then the edition source lock last:

Lander-Regenerate: node src/base/contract-docs.mjs write
Lander-Regenerate: node scripts/edition-authoring/cli.mjs lock
