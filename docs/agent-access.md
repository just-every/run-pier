# Agent access

A company's own agent connects to Pier through one door at `/mcp` (MCP
2026-07-28, 2025-11-25 and 2025-06-18). It acts for one person in Pier, its
sponsor, and can never see or do more than that person's current Pier role
allows. People manage it on the **Agents** page at `/agents`: company policy,
Pause, approvals, the audit of every call and revoking an agent.

| Tool | What it does | Class |
| --- | --- | --- |
| `pier.orders.read` | What waits to be sent, oldest first: days waiting, late, and whether everything left is set aside and can go. Also the latest shipments with their tracking numbers | standard |
| `pier.stock.read` | Items, bins and positions. For each item: on hand, reserved (set aside), available (free to promise), expected, and waiting (ordered but not yet set aside) | standard |
| `pier.dispatch.post` | Record a parcel with its tracking number | standard |
| `pier.orders.create` | Enter an order and set aside what is free | standard |
| `pier.orders.reserve` | Set stock aside for an order that was still short | standard |
| `pier.parties.read`, `pier.parties.update` | Find, add or correct a customer or supplier | standard |
| `pier.purchasing.read` | Draft purchase orders, and committed ones still expecting goods | standard |
| `pier.receiving.post` | Record a delivery, short ones included | standard |
| `pier.counts.manage` | Record a count or write-off with its reason, then post it | standard; *money* when posting removes stock |
| `pier.purchasing.plan` | Prepare a draft purchase order | standard |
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
starts with lets standard work run and asks an owner before a write-off. Its
amount is the recorded cost of the stock removed. An owner can allow more on
`/agents`, for example write-offs up to an amount, or ask for approval of
everything. Stock whose cost Pier never recorded has no amount, so a limit in
dollars does not cover it.

An agent prepares purchase orders; a person approves and commits them in
Purchasing. Invoices, returns, transfers, items, bins, roles, settings and
messages to suppliers and customers stay in Pier's screens.

## A write-off

A bin whose count differs from Pier is held until someone looks again. So an
agent records the count with its reason, records it a second time after
looking again, and then posts it, which is the step the policy may hold.

## Connecting a company

When the installation is set up through Run Edit Run's Business, the Business
signs its policy and team with the installation's owner-claim key ring: the
owner and team members bind to existing Pier people, and the Business can stop
or pause every agent at once. Without a Business, the owner sets the policy on
`/agents`.

Whoever deploys Pier can also issue their agent its own grant for one job, "Run
the stock" (`run-stock`, scopes `pier:read` and `pier:write`), acting for the
installation's first active owner. See [Operations](../OPERATIONS.md#the-agents-own-grant).
Without the installer's public keys this path does not exist.

Run `node node_modules/@runeditrun/rer/cli/agent-door.mjs .` to check the door
against the shared conformance suite.
