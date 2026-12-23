import { freeIn } from './channels/publications';
import { shopHold } from './checkout-hold-records';
import { kitDefinition, reservedKits } from './kits';
import { decimal, fail, format, get, id, item, Problem, row, type Context, type Row } from './model';
import { reserve, routeOrder } from './orders';
import { publishedWarehouses } from './routing';
import { freezing } from './stocktakes';

const LONGEST = 24 * 60, KEPT_DAYS = 7;
const named = (value: any, known: string[], what: string) => {
  const unknown = Object.keys(value ?? {}).filter(key => !known.includes(key));
  if (unknown.length) fail('UNKNOWN_FIELD', `${what} does not take ${unknown.join(', ')}. It takes ${known.join(', ')}.`, { fields: unknown });
};
const short = (rows: { itemId: string; sku: string; wanted: string; available: string }[]): never =>
  fail('HOLD_SHORT', `Nothing is held. ${rows.map(line => `${line.sku}: ${line.wanted} wanted, ${line.available} free`).join('; ')}.`, { short: rows });

/** A connected shop holds a whole basket for a stated time, or nothing. */
export function checkoutHolds(c: Context, type: string, p: any): Row | undefined {
  if (type !== 'checkout.hold' && type !== 'checkout.release') return;
  if (c.backgroundPolicy?.collection !== 'channels') throw new Problem('FORBIDDEN', 'Only a connected shop holds stock for a checkout.', null, 403);
  if (type === 'checkout.release') {
    named(p, ['holdId'], 'A release');
    const hold = shopHold(c, p.holdId);
    if (hold.status === 'held') { hold.status = 'released'; hold.endedAt = c.now; hold.version++; }
    return hold;
  }
  named(p, ['minutes', 'lines', 'shipTo', 'channelLocation'], 'A checkout hold');
  if (!Number.isInteger(p.minutes) || p.minutes < 1 || p.minutes > LONGEST) fail('HOLD_TIME', `Say how long to hold the goods: whole minutes, from 1 to ${LONGEST}.`);
  if (!Array.isArray(p.lines) || !p.lines.length || p.lines.length > 100) fail('LINES', 'Hold from 1 to 100 lines.');
  const channel = get(c.s, 'channels', c.backgroundPolicy.id);
  const lines = p.lines.map((line: any) => {
    named(line, ['itemId', 'quantity'], 'A held line');
    const goods = item(c.s, line.itemId), kit = kitDefinition(c.s, goods.id);
    return { id: id(), itemId: goods.id, quantity: format(decimal(line.quantity, true)), dispatched: '0', cancelled: '0', ...(kit ? { kit: structuredClone(kit) } : {}) };
  });
  const { allocations, warehouses } = setAside(c, channel, lines, p);
  const cutoff = new Date(Date.parse(c.now) - KEPT_DAYS * 86400000).toISOString();
  c.s.checkoutHolds = c.s.checkoutHolds.filter(hold => hold.status === 'held' || hold.endedAt > cutoff);
  const hold = row(c, 'checkoutHolds', {
    channelId: channel.id, lines: lines.map(({ itemId, quantity }: Row) => ({ itemId, quantity })), allocations, warehouses,
    status: 'held', expiresAt: new Date(Date.parse(c.now) + p.minutes * 60000).toISOString(), endedAt: null, orderId: null,
  });
  keepBuffer(c, channel, lines, p.channelLocation);
  return hold;
}

/** The pieces a paid order for this basket would reserve, found by the order's own routing and reservation. */
function setAside(c: Context, channel: Row, lines: Row[], p: any) {
  const { reservations, traceReservations } = c.s, order: Row = { id: id(), version: 0, customerId: channel.stallLink.customerId, lines };
  c.s.reservations = [...reservations]; c.s.traceReservations = [...traceReservations];
  routeOrder(c, order, { routingSource: `channel:${channel.id}`, shipTo: p.shipTo, channelLocation: p.channelLocation, warehouse: channel.warehouse });
  if (order.routing.status === 'waiting') fail('HOLD_WAREHOUSE', `Nothing is held. ${order.routing.reason}`);
  let blocked = false;
  try { reserve(c, order); } catch (error) { if ((error as Problem).code !== 'KIT_SHORTAGE') throw error; blocked = true; }
  const mine = c.s.reservations.filter(reservation => reservation.orderId === order.id);
  const lacking = lines.map(line => ({ line, got: line.kit ? reservedKits(c.s, line) : mine.filter(reservation => reservation.orderLineId === line.id).reduce((sum, reservation) => sum + BigInt(reservation.quantity), 0n) }))
    .filter(({ line, got }) => got < decimal(line.quantity) && (!blocked || line.kit));
  // Goods in a frozen bin cannot be set aside, so a buyer must not pay for them now.
  const take = freezing(c.s, mine.map(reservation => reservation.locationId));
  if (take) fail('STOCKTAKE_FROZEN', `Nothing is held. Stocktake ${take.reference} keeps these bins still until it is completed or cancelled.`, { stocktakeId: take.id });
  if (lacking.length) short(lacking.map(({ line, got }) =>({ itemId: line.itemId, sku: get(c.s, 'items', line.itemId).sku, wanted: line.quantity, available: format(got) })));
  Object.assign(c.s, { reservations, traceReservations });
  return { warehouses: order.routing.reserveWarehouses, allocations: mine.map(({ itemId, locationId, quantity }) => ({ itemId, locationId, quantity })) };
}

/** What the owner keeps back from this shop is not the shop's to hold either. */
function keepBuffer(c: Context, channel: Row, lines: Row[], location?: string) {
  const buffer = decimal(channel.buffer ?? '0'), warehouses = publishedWarehouses(c.s, channel, location);
  const lacking = [...new Set<string>(lines.map(line => line.itemId))].flatMap(itemId => {
    const missing = buffer - freeIn(c.s, itemId, warehouses);
    if (missing <= 0n) return [];
    const wanted = lines.filter(line => line.itemId === itemId).reduce((sum, line) => sum + decimal(line.quantity), 0n);
    return [{ itemId, sku: get(c.s, 'items', itemId).sku, wanted: format(wanted), available: format(wanted > missing ? wanted - missing : 0n) }];
  });
  if (lacking.length) short(lacking);
}
