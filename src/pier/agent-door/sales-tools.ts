import type { ToolContext, ToolDefinition } from '../../modules/agent-door/index.ts'
import { companyCurrency } from '../business'
import type { Row, State } from '../model'
import { load } from '../storage'
import { again, command, day, lines, native, object, quantity, records, text, type DoorHost } from './native'
import { orderRow } from './work'
import { itemLine, partyName, write } from './write-tool'

const itemLines = object({ itemId: text, quantity, price: { ...quantity, description: 'Agreed unit price in the company\'s currency, which the answer names. Leave out to use the customer\'s price list.' } }, ['itemId', 'quantity'])
const address = object({ address1: text, city: text, state: text, postalCode: text, country: { type: 'string', pattern: '^[A-Za-z]{2}$' } })

/** What a held order needs a reader to know: what is set aside, what is short and whether it can go now. */
export const afterOrder = async (host: DoorHost, ctx: ToolContext, orderId: unknown) => {
  const s = await records(host, ctx), current = orderOf(s, orderId)
  if (!current) return { order: { id: String(orderId) } }
  const chosen = current.routing?.status === 'routed' ? { warehouseReason: current.routing.reason } : {}
  return { order: { ...withoutNames(orderRow(s, current, new Date(ctx.now()).toISOString().slice(0, 10))), ...chosen } }
}
// A write's answer is kept for exact retries, so it names the customer by id only.
const withoutNames = ({ customer, ...order }: ReturnType<typeof orderRow>) => ({ ...order, ...(customer ? { customerId: (customer as Row).id } : {}) })

/** Everything set aside for the order, which is what the screen's dispatch form offers. */
const reservedLines = (order: Row | undefined) => (order?.lines ?? []).filter((line: Row) => !/^0+(\.0*)?$/.test(line.reserved ?? '0')).map((line: Row) => ({ orderLineId: line.id, quantity: line.reserved }))
export const orderOf = (s: State, id: unknown) => s.orders.find(order => order.id === id)

export function salesTools(host: DoorHost): ToolDefinition[] {
  return [
    write(host, {
      name: 'pier.parties.update', title: 'Add or correct a customer or supplier', clauses: ['PIER-002'],
      description: 'Adds a customer or supplier, or with partyId and its current version corrects one. Look for them with pier.parties.read first, so nobody is entered twice.',
      inputSchema: object({ kind: { type: 'string', enum: ['customer', 'supplier'] }, name: text, email: text, partyId: text, version: { type: 'integer', minimum: 1 } }, ['kind', 'name']),
      summary: async args => ({ target: { name: String(args.name), ...(args.email ? { email: String(args.email) } : {}) }, items: [`${args.partyId ? 'Correct' : 'Add'} ${args.kind}`] }),
      run: async (args, ctx) => {
        const { partyId, version, ...party } = args
        const saved = await command(host, ctx, 'party.save', { ...party, ...(partyId ? { id: partyId, version } : {}) })
        return { party: { id: saved.id, version: saved.version, kind: args.kind } }
      },
    }),
    write(host, {
      name: 'pier.orders.create', title: 'Enter a sales order', clauses: ['PIER-004'],
      description: 'Enters a sales order and sets aside what is free, exactly as the New sales order form does. Name the warehouse that ships it. Without one, the owner\'s routing rule or the only warehouse there is decides, and warehouseReason says so; with several and no rule nothing is set aside, and nothingSetAside says what is missing. The answer shows what is reserved and what is short (backorder); promise a customer only what is reserved. The same goods for the same customer within two days, or a customerPO that customer already has an order for, are refused as a repeat unless again is true.',
      inputSchema: object({ customerId: text, customerPO: { ...text, description: 'The customer\'s own order number. It is entered once for a customer.' }, lines: lines(itemLines), promiseDate: day, requestedDate: day, warehouse: text, channel: text, shipTo: address, freight: quantity, handling: quantity, again }, ['customerId', 'lines']),
      measure: args => (args.lines as Row[]).length,
      // Whoever approves it sees the prices and their currency; a later change of currency asks them again.
      summary: async (args, ctx) => {
        const s = await records(host, ctx), { currency } = companyCurrency(await load(host.env.DB)), price = (value: unknown) => value === undefined ? `at the price list, in ${currency}` : `at ${value} ${currency}`
        return { target: partyName(s, args.customerId), items: [...(args.lines as Row[]).map(line => `${itemLine(s, line)} ${price(line.price)}`),
          ...['freight', 'handling'].filter(kind => args[kind] !== undefined).map(kind => `${kind === 'freight' ? 'Freight' : 'Handling'} ${args[kind]} ${currency}`)] }
      },
      // The form enters the company's own currency too.
      run: async (args, ctx) => afterOrder(host, ctx, (await command(host, ctx, 'order.create', { ...args, currency: companyCurrency(await load(host.env.DB)).currency })).id),
    }),
    write(host, {
      name: 'pier.orders.reserve', title: 'Set stock aside for a waiting order', clauses: ['PIER-004'],
      description: 'Sets aside free stock for an order that is still short, for example after a delivery. Serve the oldest waiting order first. Name the warehouse for an order that has none yet; an order that has one is rerouted by the owner.',
      inputSchema: object({ orderId: text, warehouse: text }, ['orderId']),
      summary: async (args, ctx) => ({ items: [`Set stock aside for ${orderOf(await records(host, ctx), args.orderId)?.reference ?? args.orderId}${args.warehouse ? ` from ${args.warehouse}` : ''}`] }),
      run: async (args, ctx) => afterOrder(host, ctx, (await command(host, ctx, 'order.reserve', args)).id),
    }),
    write(host, {
      name: 'pier.dispatch.post', title: 'Record a dispatch', clauses: ['PIER-009'],
      description: 'Records that a parcel has left, with its tracking number, and takes its reserved stock out of the bins. Without lines it sends everything set aside for the order. Record it only for a parcel someone has actually handed over. A tracking number is recorded once for an order unless again is true.',
      inputSchema: object({ orderId: text, trackingNumber: text, warehouse: text, lines: lines(object({ orderLineId: text, quantity }, ['orderLineId', 'quantity'])), again }, ['orderId', 'trackingNumber']),
      measure: args => (args.lines as Row[] | undefined)?.length ?? 1,
      summary: async (args, ctx) => {
        const s = await records(host, ctx), order = orderOf(s, args.orderId)
        return { ...(order?.customerId ? { target: partyName(s, order.customerId) } : {}), items: [`Tracking ${args.trackingNumber} for ${order?.reference ?? args.orderId}`,
          ...((args.lines as Row[] | undefined) ?? reservedLines(order)).map((line: Row) => itemLine(s, { ...line, itemId: order?.lines.find((row: Row) => row.id === line.orderLineId)?.itemId }))] }
      },
      run: async (args, ctx) => {
        const { trackingNumber, lines: chosen, ...rest } = args
        const order = chosen ? undefined : await native(async () => orderOf(await records(host, ctx), args.orderId))
        const shipment = await command(host, ctx, 'dispatch.create', { ...rest, shipmentReference: trackingNumber, trackingNumber, lines: chosen ?? reservedLines(order) })
        return { shipment: { id: shipment.id, trackingNumber: shipment.reference, lines: shipment.lines.map((line: Row) => ({ orderLineId: line.orderLineId, itemId: line.itemId, quantity: line.quantity })) }, ...await afterOrder(host, ctx, args.orderId) }
      },
    }),
  ]
}
