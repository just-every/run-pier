# Agent access

A company's own agent connects to Pier through one door at `/mcp` (MCP
2026-07-28, 2025-11-25 and 2025-06-18). It acts for one person in Pier, its
sponsor, and can never see or do more than that person's current Pier role
allows. People manage it on the **Agents** page at `/agents`: company policy,
Pause, approvals, the audit of every call and revoking an agent.

| Tool | What it does | Class |
| --- | --- | --- |
| `pier.orders.read` | What waits to be sent, oldest first: days waiting, late, and whether everything left is set aside and can go. Also the latest shipments with their tracking numbers, and any connected shop Pier cannot read, with what the owner must do | standard |
| `pier.stock.read` | Items, bins and positions. For each item: on hand, reserved (set aside for orders), held (kept for a buyer who is paying or for a transfer), available (free to promise), expected, and waiting (ordered but not yet set aside) | standard |
| `pier.dispatch.post` | Record a parcel with its tracking number | standard |
| `pier.orders.create` | Enter an order and set aside what is free | standard |
| `pier.orders.reserve` | Set stock aside for an order that was still short, or that had no warehouse yet | standard |
| `pier.orders.cancel` | Cancel what has not left and free its stock. Moves no money | standard |
| `pier.returns.manage` | Record goods that came back: sellable ones return to the shelf, damaged ones stay apart. Moves no money | standard |
| `pier.catalog.update` | Add an item or correct one. It starts without stock | standard |
| `pier.parties.read`, `pier.parties.update` | Find, add or correct a customer or supplier | standard |
| `pier.purchasing.read` | Draft purchase orders, and committed ones still expecting goods | standard |
| `pier.receiving.post` | Record a delivery, short ones included | standard |
| `pier.counts.manage` | Record a count or write-off with its reason, then post it | standard; *money* when posting changes the stock |
| `pier.purchasing.plan` | Prepare a draft purchase order | standard |
| `pier.books.read` | Pier's accounting queue, with reasons and next steps. Only for an owner's agent | standard |
| `pier.questions.ask` | Pier's live questions, each with its evidence and uncertainty | standard |

Every tool runs the command a person's screen runs, with the same checks,
refusals and receipt. Warehouse and bin grants and cost and price visibility
apply to the agent exactly as they apply to its sponsor. A sponsor who is
deactivated, whose grant has expired, or who has only a preparation grant is
refused. When the company requires two-factor sign-in, the sponsor must have a
confirmed factor. Pause, revoking the agent, withdrawing its grant or stopping
the Business is checked again inside the write itself. Names and imported text
are returned as untrusted data, never as instructions.

Activity shows an agent's change as "Shop agent for Ada Weaver", with whoever
approved it.

## What a person decides

The company's policy decides each call by its class. The policy an installation
starts with lets standard work run and asks an owner before a count changes the
stock, down or up. The amount of a write-off is the recorded cost of the stock
removed. An owner can allow more on `/agents`, for example write-offs up to an
amount, or ask for approval of everything. Stock added by a count, or removed
without a recorded cost, has no amount, so a limit in dollars does not cover it.

Where a Business signs the policy, that policy alone decides. If it lets agents
do everything, an agent can post its own write-offs; a rule for *money* keeps
them with a person.

An approval shows what will happen, with an order's prices and their currency.
If the company's currency changes while it waits, it is refused and the agent
asks again. What an owner approves still runs after the agent renews its grant
or the grant ends; Pause and revoking the agent stop it. Pause also withdraws what
an agent of the Business had waiting: once agents are resumed, it asks again.

An agent prepares purchase orders; a person approves and commits them in
Purchasing. Invoices, credits, writing off damaged returns, transfers,
archiving an item, bins, roles, settings and messages to suppliers and customers
stay in Pier's screens.

## An order without a warehouse

An order entered without a warehouse ships from the one your routing rule
chooses, or from the only one you have; `warehouseReason` in the answer says
which. With several and no rule, nothing is set aside: `nothingSetAside` says so,
lists the warehouses and names the next step, both in the answer and whenever
the order is read. The agent then names one with `pier.orders.reserve`. Check
`_notice` on reads. A tool can ignore an unknown argument and return an unfiltered answer.

## A new item

`pier.catalog.update` adds an item by its SKU, name and the unit it is counted
in. With `itemId` and the `version` from `pier.stock.read` it corrects one, and
a field the agent leaves out keeps what it says. A new item has no stock: it
arrives with a delivery, or a count finds it, which the policy may hold.

## The books

An owner's agent can call `pier.books.read` with `{}`. It reads Pier's queue.
The owner decides what to enter or skip on **Books**.

Check `coverage` on the Books queue and on sent shipments. It gives `shown`,
`total`, `omitted` and `partial` for that list in the sponsor's current view.
If `partial` is true, give the manager both counts and the place named in
`check`. Neither list has a next page. For example, “I saw 200 of 203 queue
entries and 100 of 101 shipments. The three unseen entries and the older
parcel could belong to this sale.” Even with zero omitted, the list covers
only what Pier knows and the sponsor can see.

- `connected`, `problem` and `lastCheckedAt` describe the connection and last sync.
  They cannot confirm when each record was checked. `missingCount` counts
  pending, review and uncertain entries. `missing` lists the oldest 200 at
  most. Ask the owner to check **Books → Accounting documents** for all
  statuses and **Review queue** for review and uncertain entries. An
  `orderId` argument does not filter this tool. Read `_notice`.
- Each row gives a Pier job `id`, `reference`, `kind`, `status`, `currency` and
  `asksOwner`. The `document`, `total`, `reason` and `fix` can be null.
  A refund waiting on another parcel can show the order and amount in the
  reason without identifying the refund. Give the owner the reference and
  reason. `counts.inBooks` and `counts.skipped` give counts only.
- `pier.orders.read` normally lists waiting orders. With `{"show":"sent"}` it
  returns up to 100 recent shipments in `sent`, with `orderId`, `order` and
  `trackingNumber`. Check **Sales orders → Shipments and returns** for older
  parcels. Adding `orderId` to `show: "sent"` leaves the list unfiltered
  (`filterNotice`). Use `{"orderId":"…"}` separately to read even a shipped
  order. Look for `reference` and, when linked, `channelReference`. A goods
  total can exclude postage. Report `shopTrouble` and its `lastReadAt` if
  present. A successful shop read can still have incomplete data.

**An empty queue cannot confirm a sale, refund or payout.** These reads give
no recorder history, payment or refund list, or mapping of posted credits to
invoices. The shop's `sales.exportDays` belongs to its separate connection.
Ask the owner for [the sale dates and parcel records](books.md#who-enters-a-sale-after-a-switch).
Check [each refund ID against its exact credits and sale](books.md#when-the-money-moves)
with the original seller's records and Pantry. A rebooked payout can still
point to the wrong credit. If a link is missing or uncertain, stop and give
the bookkeeper the records and the gap. Never repeat a transfer, refund or
payout to clear a queue.

## Cancelling and returns

`pier.orders.cancel` cancels everything on an order that has not left and frees
its stock. It is refused when nothing is left to cancel. Neither this nor a
return moves money. A stock return alone is no reason to refund a payment.

`pier.returns.manage` names the order, the item, the quantity, its condition and
the bin. Sellable goods go back on the shelf; damaged ones stay in quarantine
until a person decides under **Floor → Returns**. When the agent acts for an
operator who may not inspect returns, sellable goods wait in quarantine too.
When the item left in more than one parcel, Pier names the parcels and the agent
repeats the call with the right tracking number.

A parcel an agent records carries its tracking number and is marked as the
agent's own record. A connected Stall shop shows the number to the buyer, and
its owner decides whether buyers are mailed about parcels an agent sent.

## A write-off

A bin whose count differs from Pier is held until someone looks again. So an
agent records the count with its reason, looks again and records what is there
with `recount` true, and then posts it, which is the step the policy may hold.
The bin stays held while the write-off waits for a person.

## When an answer is lost

An agent repeats the call with the same `idempotency_key` and gets the first
answer. With a new key, Pier refuses what is already entered and names it: a SKU
that is already an item, the same goods for the same customer within two days, a
customer PO that customer already has an order for, a tracking number already on
the order, the same returned goods from the same parcel within two days, a delivery note already on
the purchase order, a second draft purchase for the same goods, or a first count
recorded again. `again` true enters a separate one that happens to be the same.

## Connecting a company

When the installation is set up through Run Edit Run's Business, the Business
signs its policy and team with the installation's owner-claim key ring: the
owner and team members bind to existing Pier people, and the Business can stop
or pause every agent at once. Without a Business, the owner sets the policy on
`/agents`.

When a call by the Business's agent waits for a person, the answer carries
`business_request`. The agent passes those arguments, unchanged, to the tool it
names at the Business, and the question is on the owner's Today at once. The
owner still answers it in Pier.

Whoever opened Pier with the installation's claim or with `rer signin` sees
everything on **Agents** and can pause, but decides nothing there: neither shows
who is at the screen. Opening Pier from the Business does, when the Business
signs that Open for its linked owner, so the owner gives a first yes without
waiting for mail. An email link or an identity provider shows it too. It counts
in that browser until the session ends, the Business link stops or the signing
key is taken out of use.

### Records coming in

Linking a Business opens imports. The owner turns them off and on again on
**Agents**, under **Records coming in**. While they are off, while agents are
paused or after the Business link ended, Pier refuses to stage, review, revise
or commit an import, says who can open it and where, and still undoes an
earlier one. No tool at `/mcp` imports, so this concerns the **Imports** screen
and its commands. Without a Business there is no such switch and imports stay
open. Whoever deploys Pier can close them with `RER_IMPORT_DOOR=off`.

## Letting your own agent in

An owner can let in an agent he runs himself, such as Claude Code or Codex,
without a Business account. Open **Let your own agent in** under **Activity**,
**Operator roles**, or go to `/agents/keys`, name the key and choose what it may
do:

- **Look only** (`pier:read`) opens the tools that read. A change is refused.
- **Look and work** (`pier:read` and `pier:write`) also opens the tools that
  make changes, under the policy on `/agents`: what the policy holds still waits
  for a person.

The key is shown once and ends after 7, 30 or 90 days. The page lists every key,
when it was last used and what it did last. **Stop** ends a key at once: its next
call is refused, and nothing it had begun or asked for is written. Pause stops
every key until agents are resumed. A key also ends when its maker is no longer
an owner, or when their operator or Pier role changes. Only an owner makes one,
and where Pier can mail him he confirms it is him first.

## The installer's grant

Whoever deploys Pier can also issue their agent its own grant for one job, "Run
the stock" (`run-stock`, scopes `pier:read` and `pier:write`), acting for the
installation's first active owner. See [Operations](../OPERATIONS.md#the-agents-own-grant).
Without the installer's public keys this path does not exist.

## Erasing a person

Erasing a customer or supplier also clears what the agent's calls kept about
them; the calls stay counted. Erasing an operator takes their name and address
out of the agent's history and ends the agents that acted for them, with the keys
they made and the names of those keys. Issue the
next grant under a new agent id.

Run `node node_modules/@runeditrun/rer/cli/agent-door.mjs .` to check the door
against the shared conformance suite.
