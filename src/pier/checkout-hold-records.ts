import { balance, decimal, fail, held, reserved, type Context, type Row, type State } from './model';

// A checkout hold sets stock aside while a buyer pays. It holds pieces only while
// its status is 'held'; every other status keeps the record of how it ended.

export const activeCheckoutHolds = (s: State) => s.checkoutHolds.filter(hold => hold.status === 'held');

/** A hold ends at its stated time, whether or not anything runs then. It also ends when its pieces are gone: a version
 * from before checkout holds, run in between, sells them. The latest hold gives way first. */
export function endElapsedHolds(s: State, now: string) {
  const active = activeCheckoutHolds(s), end = (hold: Row, endedAt: string) => { Object.assign(hold, { status: 'expired', endedAt }); hold.version++; };
  for (const hold of active) if (hold.expiresAt <= now) end(hold, hold.expiresAt);
  const gone = ({ itemId, locationId }: Row) => balance(s, itemId, locationId) < reserved(s, itemId, locationId) + held(s, itemId, locationId);
  for (const hold of active.reverse()) if (hold.status === 'held' && hold.allocations.some(gone)) end(hold, now);
  return active.some(hold => hold.status !== 'held');
}

export const holdView = ({ id, version, status, expiresAt, endedAt, orderId, lines }: Row) => ({ id, version, status, expiresAt, endedAt, orderId, lines });

/** How a hold stands now. A repeated request answers with its first result, which may be long over. */
export function holdNow(s: State, first: Row) {
  const hold = s.checkoutHolds.find(row => row.id === first.id);
  if (hold || first.status !== 'held') return holdView(hold ?? first);
  const order = s.orders.find(row => row.checkoutHold?.id === first.id && row.checkoutHold.status === 'converted');
  return { ...holdView(first), status: order ? 'converted' : 'ended', endedAt: order?.checkoutHold.endedAt ?? null, orderId: order?.id ?? null };
}

/** A connected shop reaches its own holds and no other shop's. */
export function shopHold(c: Context, holdId: unknown): Row {
  const channelId = c.backgroundPolicy?.collection === 'channels' ? c.backgroundPolicy.id : null;
  return c.s.checkoutHolds.find(hold => hold.id === holdId && hold.channelId === channelId) ?? fail('NOT_FOUND', 'This shop has no such checkout hold.', { holdId });
}

/** The paid order takes over the pieces its hold kept, in the same change, so nobody can take them in between. */
export function convertHold(c: Context, order: Row, holdId: unknown): Row {
  const hold = shopHold(c, holdId);
  if (hold.status === 'converted') fail('HOLD_USED', `This hold already became ${c.s.orders.find(row => row.id === hold.orderId)?.reference ?? 'an order'}. Nothing was entered.`, { orderId: hold.orderId });
  if (hold.status === 'held') { Object.assign(hold, { status: 'converted', endedAt: c.now, orderId: order.id }); hold.version++; }
  order.checkoutHold = { id: hold.id, status: hold.status, kept: false, endedAt: hold.endedAt };
  return hold;
}

/** The shop hears that its pieces were kept only when the order is for them and has every one. */
export function confirmKept(order: Row, hold: Row, lines: Row[]) {
  const pieces = (rows: Row[], itemId: string) => rows.filter(row => row.itemId === itemId).reduce((sum, row) => sum + decimal(row.quantity), 0n);
  order.checkoutHold.kept = hold.orderId === order.id && lines.every(line => decimal(line.backorder) === 0n && pieces(lines, line.itemId) <= pieces(hold.lines, line.itemId));
}

/** The order ships from where its pieces were held, as long as the owner's routing allows that warehouse for it. */
export function keepHeldWarehouses(order: Row, hold: Row) {
  if (hold.orderId !== order.id || !hold.warehouses.every((warehouse: string) => order.routing.eligible.includes(warehouse))) return;
  order.warehouse = hold.warehouses[0];
  Object.assign(order.routing, { selectedWarehouse: order.warehouse, reserveWarehouses: hold.warehouses });
}
