# Agent access

A company's own agent connects to Pier through one door at `/mcp` (MCP
2026-07-28, 2025-11-25 and 2025-06-18). It acts for one person in Pier, its
sponsor, and can never see or do more than that person's current Pier role
allows. People manage it on the **Agents** page at `/agents`: company policy,
Pause, the audit of every call and revoking an agent.

| Tool | What it does | Class | Clauses |
| --- | --- | --- | --- |
| `pier.stock.read` | Items, bins and stock positions (on hand, reserved, available) the sponsor may see, optionally for one item or warehouse | standard | STOCK-001, TRACE-001 |
| `pier.questions.ask` | Pier's live questions: stock for an item, open orders, an order's shortage, late purchases, margin, supplier and allocation comparisons, each with its evidence and uncertainty | standard | AGENT-006 |

Both tools only read. Warehouse and bin grants, cost and price visibility and
the owner-only questions apply to the agent exactly as they apply to its
sponsor in Pier's own screens. A sponsor who is deactivated, whose grant has
expired, or who has only a preparation grant is refused. When the company
requires two-factor sign-in, the sponsor must have a confirmed factor.
Item names and imported text are returned as untrusted data, never as
instructions.

Agents do not post stock, approve their own work or send messages through this
door. Preparing proposals, purchase drafts and supplier messages stays in
Pier's screens (see [Activity](activity.md)), where a person with the right
role approves the exact version.

## Connecting a company

When the installation is set up through Run Edit Run's Business, the Business
signs its policy and team with the installation's owner-claim key ring: the
owner and team members bind to existing Pier people, and the Business can stop
or pause every agent at once. Without a Business, the owner sets the policy on
`/agents`. Run `node node_modules/@runeditrun/rer/cli/agent-door.mjs .` to check
the door against the shared conformance suite.
