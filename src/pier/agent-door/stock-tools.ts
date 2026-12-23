import { ToolRefusal, type ToolContext, type ToolDefinition } from '../../modules/agent-door/index.ts'
import { get, type Row, type State } from '../model'
import { load } from '../storage'
import { countReviewState } from '../warehouse'
import { again, command, day, lines, object, quantity, records, text, type DoorHost } from './native'
import { countClasses, shortLines, writeOffCents } from './write-off'
import { itemLine, partyName, write } from './write-tool'

const price = { ...quantity, description: 'Unit price in USD' }
const binName = (s: State, id: unknown) => { const bin = s.locations.find(row => row.id === id); return bin ? `${bin.name}, ${bin.warehouse}` : String(id) }

/** The sheet to write this count on, as the Counts screen chooses it: a fresh one, or the bin's recount. */
async function countSheet(host: DoorHost, ctx: ToolContext, { locationId, recount }: Record<string, unknown>): Promise<Row> {
  const s = await load(host.env.DB), open = s.counts.find(count => count.locationId === locationId && count.awaitingRecount)
  if (!open) return command(host, ctx, 'count.capture', { locationId })
  // A repeat of the first count must never pass for the second look.
  const reason = 'The first count of this bin differs from Pier and is already recorded. Look again, then record what is there with recount true. Nothing was entered.'
  if (!recount) throw new ToolRefusal('recount_required', reason, { countId: open.id, version: open.version, reason })
  const latest = s.counts.filter(count => (count.id === open.id || count.recountOf === open.id) && !s.counts.some(newer => newer.supersedes === count.id))[0]
  if (latest.status === 'captured' && !countReviewState(s, latest).stale) return latest
  return command(host, ctx, 'count.recount', { countId: latest.id })
}

async function recordCount(host: DoorHost, ctx: ToolContext, args: Record<string, unknown>) {
  const sheet = await countSheet(host, ctx, args)
  const count = await command(host, ctx, 'count.record', { countId: sheet.id, version: sheet.version, reason: args.reason,
    lines: (args.lines as Row[]).map(line => ({ status: 'sellable', ...line })) })
  return { count: { id: count.id, version: count.version, locationId: count.locationId, status: count.status, lines: count.lines },
    next: count.awaitingRecount ? 'recount' : count.status === 'review' ? 'approve' : 'none' }
}

export function stockTools(host: DoorHost): ToolDefinition[] {
  return [
    write(host, {
      name: 'pier.receiving.post', title: 'Record a delivery', clauses: ['PIER-006'],
      description: 'Records goods received against a committed purchase order. Enter what physically arrived, even when it is short: the rest stays outstanding on the order. Without a cost, a line takes the purchase order\'s price. A delivery note is recorded once for an order unless again is true.',
      inputSchema: object({ poId: text, supplierReference: { ...text, description: 'The supplier\'s delivery note number' }, lines: lines(object({ poLineId: text, locationId: text, quantity, cost: price }, ['poLineId', 'locationId', 'quantity'])), again }, ['poId', 'supplierReference', 'lines']),
      measure: args => (args.lines as Row[]).length,
      summary: async (args, ctx) => {
        const s = await records(host, ctx), po = s.purchaseOrders.find(row => row.id === args.poId)
        return { ...(po?.supplierId ? { target: partyName(s, po.supplierId) } : {}), items: [`Delivery ${args.supplierReference} on ${po?.reference ?? args.poId}`,
          ...(args.lines as Row[]).map(line => `${itemLine(s, { ...line, itemId: po?.lines.find((row: Row) => row.id === line.poLineId)?.itemId })} into ${binName(s, line.locationId)}`)] }
      },
      run: async (args, ctx) => {
        // Receiving on the floor takes the order's own price as the cost, for people who may not see it.
        const order = (await load(host.env.DB)).purchaseOrders.find(row => row.id === args.poId)
        const receipt = await command(host, ctx, 'receipt.create', { ...args, lines: (args.lines as Row[]).map(line => ({ cost: order?.lines.find((row: Row) => row.id === line.poLineId)?.price, ...line })) })
        const s = await records(host, ctx), po = s.purchaseOrders.find(row => row.id === args.poId)
        return { receipt: { id: receipt.id, lines: receipt.lines.map((line: Row) => ({ poLineId: line.poLineId, itemId: line.itemId, locationId: line.locationId, quantity: line.quantity })) },
          purchaseOrder: { id: args.poId, version: po?.version ?? null, lines: (po?.lines ?? []).map((line: Row) => ({ poLineId: line.id, itemId: line.itemId, quantity: line.quantity, received: line.received })) } }
      },
    }),
    write(host, {
      name: 'pier.counts.manage', title: 'Record a count or a write-off', clauses: ['PIER-011', 'COUNT-001'], classes: ['standard', 'money'],
      description: 'Corrects stock from what is physically in a bin; this is also how damaged, lost or used stock is written off. action "record" enters the counted quantities and the reason. If they differ from Pier, the bin is held until someone looks again: record the second count of every item in the bin with recount true, then action "approve" posts the difference. Posting a difference, either way, is a money decision, a loss at the stock\'s recorded cost, so the company\'s policy may ask a person.',
      inputSchema: object({ action: { type: 'string', enum: ['record', 'approve'] }, locationId: text, reason: text,
        lines: lines(object({ itemId: text, quantity: { ...quantity, description: 'Quantity physically there, zero included' }, status: { type: 'string', enum: ['sellable', 'quarantine', 'transit'] } }, ['itemId', 'quantity'])),
        countId: text, version: { type: 'integer', minimum: 1 }, recount: { type: 'boolean', description: 'With record: this is the second look at a bin whose first count differed' } }, ['action']),
      classify: async (args, ctx) => {
        for (const field of args.action === 'record' ? ['locationId', 'lines', 'reason'] : ['countId', 'version']) if (args[field] === undefined) throw new ToolRefusal('invalid_arguments', `Action "${args.action}" needs ${field}.`, { field, reason: 'missing' })
        if (args.action === 'record') return [{ class: 'standard', facts: { measure: (args.lines as Row[]).length } }]
        const s = await load(host.env.DB)
        return countClasses(s, get(s, 'counts', String(args.countId)), new Date(ctx.now()).toISOString())
      },
      summary: async (args, ctx) => {
        const s = await records(host, ctx)
        if (args.action === 'record') return { items: [`Count of ${binName(s, args.locationId)}: ${args.reason}`, ...(args.lines as Row[]).map(line => itemLine(s, line))] }
        const count = get(await load(host.env.DB), 'counts', String(args.countId)), short = shortLines(count)
        const cents = short.length ? writeOffCents(await load(host.env.DB), count, new Date(ctx.now()).toISOString()) : null
        return { ...(cents === null ? {} : { amount: { value: cents / 100, currency: 'USD' } }), items: [`${short.length ? 'Write off stock in' : 'Post the count of'} ${binName(s, count.locationId)}: ${count.reason}`,
          ...count.lines.filter((line: Row) => line.quantity !== line.expected).map((line: Row) => `${itemLine(s, line)} counted, ${line.expected} in Pier`)] }
      },
      run: async (args, ctx) => {
        if (args.action === 'record') return recordCount(host, ctx, args)
        const count = await command(host, ctx, 'count.approve', { countId: args.countId, version: args.version })
        return { count: { id: count.id, version: count.version, locationId: count.locationId, status: count.status, lines: count.lines }, next: 'none' }
      },
    }),
    write(host, {
      name: 'pier.purchasing.plan', title: 'Prepare a purchase order', clauses: ['PIER-005', 'AGENT-002'],
      description: 'Prepares a draft purchase order with its reason for a person to approve and commit in Purchasing. It buys nothing by itself. A second draft for the same goods is refused as a repeat unless again is true.',
      inputSchema: object({ supplierId: text, promiseDate: day, destinationWarehouse: text, reason: text, freight: price, lines: lines(object({ itemId: text, quantity, price }, ['itemId', 'quantity', 'price'])), again }, ['supplierId', 'promiseDate', 'reason', 'lines']),
      measure: args => (args.lines as Row[]).length,
      summary: async (args, ctx) => { const s = await records(host, ctx); return { target: partyName(s, args.supplierId), items: [String(args.reason), ...(args.lines as Row[]).map(line => `${itemLine(s, line)} at ${line.price}`)] } },
      run: async (args, ctx) => {
        const po = await command(host, ctx, 'po.draft', args)
        return { purchaseOrder: { id: po.id, version: po.version, reference: po.reference, status: po.status, lines: po.lines.map((line: Row) => ({ poLineId: line.id, itemId: line.itemId, quantity: line.quantity })) }, next: 'A person approves and commits it in Purchasing.' }
      },
    }),
  ]
}
