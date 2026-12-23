import { ToolRefusal, type ToolContext, type ToolDefinition } from '../../modules/agent-door/index.ts'
import { same } from '../floor/codes'
import type { Row, State } from '../model'
import { returnLookup } from '../returns-lookup'
import { again, command, object, quantity, records, text, type DoorHost } from './native'
import { afterOrder, orderOf } from './sales-tools'
import { itemLine, partyName, write } from './write-tool'

const customerOf = (s: State, order: Row | undefined) => order?.customerId ? { target: partyName(s, order.customerId) } : {}

/** The one parcel line these goods came back from. Several that fit are named, never guessed. */
function returnedLine(s: State, { orderId, itemId, trackingNumber, shipmentLineId }: Record<string, unknown>) {
  const sent = returnLookup(s, orderId).filter(line => line.orderId === orderId && line.itemId === itemId
    && (!trackingNumber || same(line.shipmentReference, trackingNumber)) && (!shipmentLineId || line.shipmentLineId === shipmentLineId))
  if (!sent.length) throw new ToolRefusal('nothing_to_return', undefined, { reason: 'No parcel of this order still has this item to return. Read the order and its parcels with pier.orders.read. Nothing was entered.' })
  if (sent.length > 1) throw new ToolRefusal('choose_parcel', undefined, { reason: 'This item left on more than one parcel line. Repeat with the trackingNumber it came back from, or with its shipmentLineId when one parcel holds it twice. Nothing was entered.',
    parcelLines: sent.map(line => ({ trackingNumber: line.shipmentReference, shipmentLineId: line.shipmentLineId, returnable: line.remaining })) })
  return sent[0]
}

/** What undoes a sale in the warehouse. The shop or whoever sold it settles the money. */
export function returnTools(host: DoorHost): ToolDefinition[] {
  return [
    write(host, {
      name: 'pier.orders.cancel', title: 'Cancel what has not left', clauses: ['PIER-010'],
      description: 'Cancels everything on an order that has not been sent and frees the stock set aside for it. It cannot be undone; enter a new order instead. It moves no money: refund a shop sale in the shop, and cancel here once the shop has accepted the cancellation.',
      inputSchema: object({ orderId: text, reason: text }, ['orderId', 'reason']),
      summary: async (args, ctx) => {
        const s = await records(host, ctx), order = orderOf(s, args.orderId)
        return { ...customerOf(s, order), items: [`Cancel what is unsent on ${order?.reference ?? args.orderId}: ${args.reason}`] }
      },
      run: async (args, ctx) => {
        await command(host, ctx, 'order.cancel', args)
        return afterOrder(host, ctx, args.orderId)
      },
    }),
    write(host, {
      name: 'pier.returns.manage', title: 'Record goods that came back', clauses: ['PIER-010'],
      description: 'Records goods a customer sent back, against the order they left on. condition "sellable" puts them back on the shelf; "damaged" keeps them apart in quarantine, where a person decides. Record only goods someone has received and looked at. It moves no money. When a shop already recorded the return, enter the same goods here once, because the shop does not change stock in Pier.',
      inputSchema: object({ orderId: text, itemId: text, quantity, condition: { type: 'string', enum: ['sellable', 'damaged'] }, locationId: { ...text, description: 'The bin they were put in, from pier.stock.read' }, reason: text,
        trackingNumber: { ...text, description: 'The parcel they left in, when the item left in more than one' }, shipmentLineId: { ...text, description: 'The parcel line, from the choose_parcel refusal, when one parcel holds the item twice' }, again }, ['orderId', 'itemId', 'quantity', 'condition', 'locationId', 'reason']),
      summary: async (args, ctx) => {
        const s = await records(host, ctx), order = orderOf(s, args.orderId)
        return { ...customerOf(s, order), items: [`Return on ${order?.reference ?? args.orderId}: ${itemLine(s, args)}, ${args.condition === 'sellable' ? 'back on the shelf' : 'damaged, kept apart'}`, String(args.reason)] }
      },
      run: async (args: Record<string, unknown>, ctx: ToolContext) => {
        const { orderId, itemId, trackingNumber, ...goods } = args, line = returnedLine(await records(host, ctx), args)
        const back = await command(host, ctx, 'return.scan', { ...goods, code: orderId, shipmentId: line.shipmentId, shipmentLineId: line.shipmentLineId, disposition: args.condition === 'sellable' ? 'restock' : 'quarantine' })
        return { return: { id: back.id, orderId, itemId, quantity: back.quantity, status: back.status, locationId: back.locationId, trackingNumber: line.shipmentReference } }
      },
    }),
  ]
}
