import { decimal, fail, type Context, type Row } from '../model'

// A call repeated with its own idempotency_key answers from the first one. An agent that lost the answer and asks again
// with a new key would sell, send or receive the same goods twice. These find the first one in the records, inside the
// command's own admission, so two calls at once cannot both pass.

const RECENT = 2 * 86400000
const plain = (value: unknown) => String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US')
const goods = (lines: Row[]) => lines.map(line => `${line.itemId} ${decimal(line.quantity)}`).sort().join()
const recent = (c: Context, row: Row) => Date.parse(c.now) - Date.parse(row.createdAt) < RECENT

export function refuseRepeat(c: Context, type: string, p: Record<string, any>) {
  if (!c.actor.agent || c.actor.agent.again) return
  const { s } = c, refuse = (code: string, first: Row, said: string): never =>
    fail(code, `${said} Nothing was entered. Repeat with again true only when this is a separate one.`, { id: first.id, createdAt: first.createdAt })
  if (type === 'item.save' && !p.id) {
    const first = s.items.find(item => plain(item.sku) === plain(p.sku))
    if (first) fail('ALREADY_ENTERED', `${first.sku} is already an item, ${first.name}. Nothing was entered. To correct it, repeat with its itemId and version.`, { id: first.id, version: first.version, createdAt: first.createdAt })
  }
  if (type === 'order.create') {
    const first = s.orders.findLast(order => order.customerId === p.customerId && order.documentType !== 'quote' && !order.cancelReason && recent(c, order) && goods(order.lines) === goods(p.lines))
    if (first) refuse('ALREADY_ENTERED', first, `${first.reference} already has the same goods for this customer.`)
    const po = plain(p.customerPO), entered = po && s.orders.findLast(order => order.customerId === p.customerId && order.documentType !== 'quote' && !order.cancelReason && plain(order.customerPO) === po)
    if (entered) refuse('ALREADY_ENTERED', entered, `${entered.reference} is already entered for customer PO ${entered.customerPO}.`)
  }
  if (type === 'dispatch.create') {
    const first = s.shipments.findLast(shipment => shipment.orderId === p.orderId && plain(shipment.reference) === plain(p.shipmentReference))
    if (first) refuse('ALREADY_DISPATCHED', first, `A parcel with tracking number ${first.reference} is already recorded for this order.`)
  }
  if (type === 'return.scan') {
    const first = s.returns.findLast(row => row.shipmentLineId === p.shipmentLineId && recent(c, row) && decimal(row.quantity) === decimal(p.quantity))
    if (first) refuse('ALREADY_RETURNED', first, 'The same goods from this parcel are already recorded as returned.')
  }
  // Cancelling twice, or after everything left, would mark a sent order as cancelled.
  if (type === 'order.cancel') {
    const order = s.orders.find(row => row.id === p.orderId)
    if (order?.lines.every((line: Row) => decimal(line.quantity) <= decimal(line.dispatched) + decimal(line.cancelled))) fail('NOTHING_TO_CANCEL', `Nothing on ${order.reference} is still waiting to be sent. Nothing was changed. Record goods that came back with pier.returns.manage.`)
  }
  if (type === 'receipt.create') {
    const first = s.receipts.findLast(receipt => receipt.poId === p.poId && receipt.status === 'posted' && plain(receipt.supplierReference) === plain(p.supplierReference))
    if (first) refuse('ALREADY_RECEIVED', first, `Delivery ${first.supplierReference} is already recorded on this purchase order.`)
  }
  if (type === 'po.draft') {
    const first = s.purchaseOrders.findLast(po => po.supplierId === p.supplierId && po.status === 'draft' && recent(c, po) && goods(po.lines) === goods(p.lines))
    if (first) refuse('ALREADY_PREPARED', first, `${first.reference} is already a draft for the same goods from this supplier.`)
  }
}
