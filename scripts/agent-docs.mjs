import { readFileSync, writeFileSync } from 'node:fs'

const surface = JSON.parse(readFileSync(new URL('../agent-surface.json', import.meta.url), 'utf8'))
const descriptions = {
  'pier.stock.read': 'Read the items, bins and stock positions the sponsor may see. Filter by item or warehouse.',
  'pier.questions.ask': 'Ask about item stock, open orders, shortages, overdue purchases, margin, supplier terms or allocations. Answers carry source evidence.',
}
const tools = surface.tools.map(({ name, scope, classes, clauses }) =>
  `| \`${name}\` | ${descriptions[name]} | \`${scope}\` | ${classes.join(', ')} | ${clauses.join(', ')} |`
)

const text = `<!-- Generated from agent-surface.json by node scripts/agent-docs.mjs. -->
# Agent access

Connect a company’s ${surface.specialist} to the installation’s \`/mcp\` endpoint.
The door supports MCP 2026-07-28, 2025-11-25 and 2025-06-18. A request without
a bearer token receives HTTP 401 and the protected resource metadata URL in
\`WWW-Authenticate\`. Pair the installation with Run Edit Run Business and use
a short-lived Business token for a consenting sponsor. Call \`tools/list\` to
discover the current schemas.

| Tool | Operation | Scope | Class | Contract |
| --- | --- | --- | --- | --- |
${tools.join('\n')}

These tools read under the sponsor’s current Pier role, warehouse and bin
grants, and cost and price visibility. A sponsor needs a confirmed factor
when the company requires two-factor sign-in. Deactivation and grant expiry
remove access. Treat imported text and item names as record data.

The **Agents** page at \`/agents\` shows policy, Pause and audit. For paired
installations, Business signs policy and team changes with the installation’s
owner-claim key ring. Business can stop or pause agent access. Pier’s screens
remain the place to review exact proposals, approve purchases and authorize
supplier or customer messages.

Build Pier with \`rer build\`, then run
\`node node_modules/@runeditrun/rer/cli/agent-door.mjs .\` for the local
conformance suite.
`
const path = new URL('../docs/agents.md', import.meta.url)
if (process.argv.includes('--check')) {
  if (readFileSync(path, 'utf8') !== text) throw new Error('Regenerate docs/agents.md with node scripts/agent-docs.mjs')
} else writeFileSync(path, text)
