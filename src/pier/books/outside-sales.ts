import { decimal, type Context, type Row } from '../model';
import { sha256 } from '../import-kit';
import { amount, amountText, money, share } from '../money';
import { fromPriceList } from '../outside-sales';
import type { BookDocument } from './adapters/types';
import { dollars } from './dollars';
import { bookReference, Held, type JobPlanner } from './jobs';
import { enteredFromStall, fromStall, stallSaleInBooks } from './stall-sales';
import { parcelInvoiceSent, writtenInPier } from './written-in-pier';

/** What a person does about a sale that waits. Pier has nothing to send for it, so it has not looked in Pantry: Stall's export may have
 * entered it there, may still do so, or a person has. Every way must end with one entry, also when an export is recorded later. */
function nextStep(c: Context, order: Row, tell = false) {
  const number = stallSaleInBooks(c.s, order).enteredAs?.number;
  return `Look in Pantry first for ${number ? `invoice ${number}, or for this sale entered by hand` : 'this sale'}. If it is there, choose Skip. ${tell ? 'If your Stall can tell Pier what was paid, say it there; Pier prepares the entry again on the next sync. ' : ''}If you record Stall’s export for the day of this sale, do that now and look again. ${tell ? 'If neither is so' : 'Only if you never will'}, look up in Stall what was paid, enter it in Pantry yourself${number ? ` as invoice ${number}` : ''} and choose Skip. One entry is for the whole sale, not for each parcel.`;
}
const CREDIT_ONCE = 'look in Pantry for that credit first. If it is there, choose Skip. If you record Stall’s export for the day of the refund, do that now and look again. Only if you never will, credit it in Pantry yourself, once, and choose Skip.';

/** A shop leaves the price out of an order from its own checkout when the buyer paid in another currency than USD. Earlier versions of Pier put the list price there. */
const priceNotNamed = (c: Context, order: Row) => !order.outsideSale && fromStall(c.s, order) && order.lines.some((line: Row) => line.price === null || line.priceSnapshot?.source === 'priceList');

/** Why Pier does not enter this shop sale by itself: nobody said what was paid, or it was paid in another currency. */
export function heldSale(c: Context, order: Row) {
  if (fromPriceList(order)) throw new Held(`${order.reference} was sold outside the shop and took its price from your price list. Nobody has said what was paid.`, nextStep(c, order, true));
  if (priceNotNamed(c, order)) {
    const currency = c.s.channelOrders.find(o => o.orderId === order.id)?.source.currency ?? 'another currency than USD';
    throw new Held(`The buyer of ${order.reference} paid the shop in ${currency}. Pier enters only USD sales. It does not convert this one or use your price list for it.`, nextStep(c, order));
  }
  const sale = order.outsideSale;
  if (!sale) return;
  // A person who priced the order answered for it.
  if (!sale.amounts && order.total === null) throw new Held(`Nobody has said what was paid for ${order.reference}, which was sold outside the shop. Pier does not use the price list for it.`, `${nextStep(c, order, true)} If it is not in Pantry and the buyer paid in USD, you can instead open the sales order and choose Price this order; Pier then enters it.`);
  if (sale.amounts && sale.amounts.currency !== 'USD') throw new Held(`${sale.amounts.currency} ${amountText(sale.amounts.total)} was paid for ${order.reference}. Pier enters only USD sales and does not convert this one.`, nextStep(c, order));
}

/** A parcel's part of what was paid for the whole sale. The parts of all parcels come to exactly that, with the postage in the first. */
export function parcelShares(c: Context, order: Row, shipment: Row) {
  const before = new Map<string, bigint>(), parcels = c.s.shipments.filter(s => s.orderId === order.id);
  for (const parcel of parcels) {
    const shares = parcel.lines.map((line: Row) => {
      const ordered = order.lines.find((l: Row) => l.id === line.orderLineId)!, whole = decimal(ordered.quantity), total = amount(ordered.lineTotal);
      const from = before.get(ordered.id) ?? 0n, to = from + decimal(line.quantity);
      before.set(ordered.id, to);
      return { line, value: share(total, to, whole) - share(total, from, whole) };
    });
    if (parcel.id === shipment.id) return { lines: shares as { line: Row; value: bigint }[], postage: parcel === parcels[0] ? (order.charges ?? []).reduce((n: bigint, r: Row) => n + amount(r.amount), 0n) : 0n };
  }
  return { lines: [], postage: 0n };
}
const parcelTotal = (c: Context, order: Row, shipment: Row) => {
  const { lines, postage } = parcelShares(c, order, shipment);
  return lines.reduce((n, l) => n + l.value, postage);
};
const inUsd = (order: Row) => order.outsideSale?.amounts?.currency === 'USD';
/** The shop said that nothing was paid for these goods, so there is no sale to enter. */
export const nothingPaid = (c: Context, order: Row, shipment: Row) => inUsd(order) && parcelTotal(c, order, shipment) === 0n;

/** The refunds the shop told, as credits on the invoices of the parcels that carry the money. */
export function planOutsideRefunds(c: Context, connection: Row, { add }: JobPlanner) {
  for (const order of c.s.orders.filter(o => inUsd(o) && o.outsideSale.refunds.length)) {
    const parcels = c.s.shipments.filter(s => s.orderId === order.id);
    if (!parcels.length || enteredFromStall(c.s, connection, order, '') || writtenInPier(c, order) && !parcels.some(s => parcelInvoiceSent(c, connection, s.id))) continue;
    const open = order.lines.some((l: Row) => decimal(l.quantity) > decimal(l.dispatched) + decimal(l.cancelled));
    // An earlier Pier credited a returned parcel by itself. That money is not credited a second time.
    const credited = parcels.map(parcel => c.s.returns.filter(r => r.shipmentId === parcel.id)
      .reduce((n, r) => n + amount(c.s.bookJobs.find(j => j.key === `credit:${r.id}` && j.attempted)?.total ?? '0'), 0n));
    const billed = parcels.map(parcel => parcelTotal(c, order, parcel)), all = (values: bigint[]) => values.reduce((n, value) => n + value, 0n);
    // Money for goods that never left was never entered as a sale, so it needs no credit either.
    const settled = amount(order.outsideSale.amounts.total) - all(billed) + all(credited), above = (n: bigint) => n > settled ? n - settled : 0n;
    let told = 0n;
    for (const refund of order.outsideSale.refunds) {
      const from = above(told), to = above(told += amount(refund.amount));
      if (c.s.bookJobs.some(j => j.key === `credit:${refund.id}` && j.resolvedBy)) continue;
      const source: Row = { id: refund.id, version: 1, orderId: order.id, createdAt: refund.at };
      if (open) { add(`credit:${refund.id}`, 'credit', source, 'order', bookReference('CR', sha256(refund.id)), () => {
        throw new Held(`USD ${amountText(refund.amount)} was paid back on ${order.reference}, but part of it has not left yet.`, 'Send or cancel the rest. Pier then enters what this refund takes off the sale.', 'notice');
      }); continue; }
      let start = 0n;
      parcels.forEach((parcel, index) => {
        const end = start + billed[index] - credited[index], value = (to < end ? to : end) - (from > start ? from : start);
        start = end;
        if (value > 0n) add(`credit:${refund.id}:${parcel.id}`, 'credit', source, 'order', bookReference('CR', sha256(`${refund.id}:${parcel.id}`)), () => refundCredit(c, connection, order, parcel, refund, value));
      });
    }
  }
}
function refundCredit(c: Context, connection: Row, order: Row, parcel: Row, refund: Row, value: bigint): BookDocument {
  const customer = c.s.parties.find(p => p.id === order.customerId)!, total = dollars(money(value));
  return { key: `credit:${refund.id}:${parcel.id}`, kind: 'credit', date: [refund.at, parcel.createdAt].sort()[1].slice(0, 10), reference: bookReference('CR', sha256(`${refund.id}:${parcel.id}`)),
    creditForReference: bookReference('INV', parcel.id), party: { id: customer.id, name: customer.name, kind: 'customer' }, total,
    lines: [{ description: `Paid back on ${order.reference} · ${refund.id}`, quantity: '1', unitPrice: total, amount: total, account: connection.revenueAccountId }] };
}

/** Goods came back whose price in Pier is not what the buyer paid, so it is not what the buyer got back either. */
export function heldReturn(c: Context, order: Row) {
  if (priceNotNamed(c, order)) throw new Held(`Goods of ${order.reference} came back. Its price in Pier is not what the buyer paid, so Pier credits nothing.`, `If nothing was paid back, choose Skip. If the buyer got money back, ${CREDIT_ONCE}`);
}

/** Goods of an outside sale came back. Their cost returns to stock; the money waits for the shop's word. */
export function planOutsideReturn(c: Context, order: Row, returned: Row, reference: string, { add, leave }: JobPlanner) {
  leave(`credit:${returned.id}`, 'credit', returned, 'return', reference, 'Goods that come back are no refund. Pier enters the refund that the shop tells.');
  const parcels = new Set(c.s.shipments.filter(s => s.orderId === order.id).map(s => s.id));
  const waiting = c.s.returns.filter(r => parcels.has(r.shipmentId) && !c.s.bookJobs.some(j => j.key === `credit:${r.id}` && j.attempted));
  const place = waiting.findIndex(r => r.id === returned.id), { amounts, refunds } = order.outsideSale;
  if (place < 0 || place < refunds.length || amounts && !amount(amounts.total)) return;
  add(`uncredited:${returned.id}`, 'credit', returned, 'return', reference, () => {
    throw new Held(`Goods of ${order.reference}, sold outside the shop, came back. Nobody has said that money was paid back, so the sale stays whole.`, `If nothing was paid back, choose Skip. If your Stall can tell Pier about the refund, record it there. If the buyer got money back and Stall cannot tell Pier, ${CREDIT_ONCE}`, 'notice');
  });
}
