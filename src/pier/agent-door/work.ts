import { dueDate } from '../floor/dispatch-board'
import { decimal, format, type Row, type State } from '../model'
import { warehouses } from '../routing'

const pick = (row: Row, keys: string[]) => Object.fromEntries(keys.filter(key => row[key] !== undefined).map(key => [key, row[key]]))
const left = (line: Row) => decimal(line.quantity) - decimal(line.dispatched) - decimal(line.cancelled)
const waits = (order: Row) => (order.documentType !== 'quote' || !!order.acceptedAt) && order.fulfilment !== 'dropship' && !order.cancelReason && order.lines.some((line: Row) => left(line) > 0n)
const byAge = (a: Row, b: Row) => a.createdAt.localeCompare(b.createdAt) || String(a.reference).localeCompare(String(b.reference))
const daysBetween = (from: string, to: string) => Math.max(0, Math.floor((Date.parse(to) - Date.parse(from.slice(0, 10))) / 86400000))
const named = (rows: Row[], id: string) => pick(rows.find(row => row.id === id) ?? { id } as Row, ['id', 'sku', 'name', 'unit'])

/** An order without a warehouse holds no stock at all, however much is free. Whoever reads it is told what is missing. */
function withoutWarehouse(s: State, order: Row) {
  if (order.routing?.status !== 'waiting' || !waits(order)) return {}
  const all = [...warehouses(s)]
  return { nothingSetAside: { reason: order.routing.reason, missing: order.routing.ruleId ? 'routing rule' : 'warehouse', warehouses: all,
    next: order.routing.ruleId ? 'The owner corrects the routing rule or the address in Sales orders.'
      : all.length ? `Call pier.orders.reserve with ${all.length === 1 ? 'this order; it ships from the only warehouse' : 'the warehouse that ships it'}.` : 'A person adds a bin under Stock first.' } }
}

/** An order as whoever sends it needs it: how long it has waited, and whether everything left on it can go now. */
export function orderRow(s: State, order: Row, today: string) {
  const due = dueDate(order), remaining = order.lines.filter((line: Row) => left(line) > 0n)
  return {
    ...pick(order, ['id', 'version', 'reference', 'createdAt', 'warehouse', 'channel', 'promiseDate', 'requestedDate', 'currency', 'total', 'creditHeld', 'customerPO', 'channelReference']),
    ...(order.customerId ? { customer: named(s.parties, order.customerId) } : {}),
    daysWaiting: daysBetween(order.createdAt, today), late: remaining.length > 0 && !!due && due < today,
    ready: remaining.length > 0 && !order.creditHeld && remaining.every((line: Row) => decimal(line.reserved) >= left(line)),
    ...withoutWarehouse(s, order),
    lines: order.lines.map((line: Row) => ({ orderLineId: line.id, item: named(s.items, line.itemId), ...pick(line, ['quantity', 'dispatched', 'cancelled', 'reserved', 'backorder', 'price']) })),
  }
}

/** What waits to be sent, oldest first. Quotes nobody accepted and supplier-direct orders are not this shop's to send. */
export function orderQueue(s: State, today: string, orderId: string | null) {
  const orders = s.orders.filter(order => orderId ? order.id === orderId : waits(order)).sort(byAge).map(order => orderRow(s, order, today))
  return { count: orders.length, ready: orders.filter(order => order.ready).length, late: orders.filter(order => order.late).length, orders }
}

export const sentOrders = (s: State) => [...s.shipments].sort((a, b) => byAge(b, a)).slice(0, 100).map(shipment => ({
  ...pick(shipment, ['id', 'orderId', 'createdAt', 'warehouse']), trackingNumber: shipment.reference, order: s.orders.find(order => order.id === shipment.orderId)?.reference ?? null,
  lines: shipment.lines.map((line: Row) => pick(line, ['orderLineId', 'itemId', 'quantity'])),
}))

/** A shop Pier cannot read keeps its new orders out of the queue. Only a person can fix it. */
export function shopTrouble(s: State) {
  const shops = s.channels.filter(channel => channel.enabled && channel.problem).map(channel => ({ ...pick(channel, ['name', 'provider', 'problem']), lastReadAt: channel.lastReceivedAt ?? null }))
  return shops.length ? { shopTrouble: shops } : {}
}

export function openPurchases(s: State, today: string) {
  return s.purchaseOrders.filter(po => !po.dropshipId && (po.status === 'draft' || po.status === 'committed' && po.lines.some((line: Row) => decimal(line.quantity) > decimal(line.received))))
    .sort((a, b) => String(a.promiseDate).localeCompare(String(b.promiseDate)) || byAge(a, b))
    .map(po => ({
      ...pick(po, ['id', 'version', 'reference', 'createdAt', 'status', 'promiseDate', 'destinationWarehouse']),
      ...(po.supplierId ? { supplier: named(s.parties, po.supplierId) } : {}),
      approved: po.approved ?? (!!po.approval && po.approval.version === po.version), late: po.status === 'committed' && !!po.promiseDate && po.promiseDate < today,
      lines: po.lines.map((line: Row) => ({ poLineId: line.id, item: named(s.items, line.itemId), ...pick(line, ['quantity', 'received', 'price']), outstanding: format(decimal(line.quantity) - decimal(line.received)) })),
    }))
}

/** Ordered but not set aside, by item: free stock is owed to these customers first. */
export function unreservedDemand(orders: Row[]) {
  const total = new Map<string, bigint>()
  for (const order of orders.filter(waits)) for (const line of order.lines) if (decimal(line.backorder) > 0n) total.set(line.itemId, (total.get(line.itemId) ?? 0n) + decimal(line.backorder))
  return new Map([...total].map(([itemId, quantity]) => [itemId, format(quantity)]))
}
