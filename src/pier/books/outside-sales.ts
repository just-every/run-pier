import { decimal, type Context, type Row } from '../model';
import { sha256 } from '../import-kit';
import { allocate, amount, amountText, money, share, toCents } from '../money';
import { fromPriceList } from '../outside-sales';
import type { BookDocument } from './adapters/types';
import { checkoutExtras, checkoutTotal, enteredEarlier, heldCheckout, invoiceJob, isCheckout, isExchange } from './checkout-sales';
import { dollars } from './dollars';
import { bookReference, Held, type JobPlanner, type Wait } from './jobs';
import { SETTLE_CREDIT, settleSale } from './settle-once';
import { enteredFromStall, fromStall, stallSaleInBooks } from './stall-sales';
import { parcelInvoiceSent, writtenInPier } from './written-in-pier';

const nextStep = (c: Context, order: Row, tell = false) => settleSale(stallSaleInBooks(c.s, order).enteredAs?.number, tell);

/** A shop leaves the price out of an order from its own checkout when the buyer paid in another currency than USD. Earlier versions of Pier put the list price there. */
const priceNotNamed = (c: Context, order: Row) => !order.outsideSale && fromStall(c.s, order) && order.lines.some((line: Row) => line.price === null || line.priceSnapshot?.source === 'priceList');

/** Why Pier does not enter this shop sale by itself: nobody said what was paid, or it was paid in another currency. */
export function heldSale(c: Context, order: Row) {
  if (fromPriceList(order)) throw new Held(`${order.reference} was sold outside the shop and took its price from your price list. Nobody has said what was paid.`, nextStep(c, order, true));
  if (priceNotNamed(c, order) && !isExchange(order)) {
    const currency = c.s.channelOrders.find(o => o.orderId === order.id)?.source.currency ?? 'another currency than USD';
    throw new Held(`The buyer of ${order.reference} paid the shop in ${currency}. Pier enters only USD sales. It does not convert this one or use your price list for it.`, nextStep(c, order));
  }
  if (isCheckout(c, order)) return heldCheckout(c, order);
  const sale = order.outsideSale;
  if (!sale) return;
  // A person who priced the order answered for it.
  if (!sale.amounts && order.total === null) throw new Held(`Nobody has said what was paid for ${order.reference}, which was sold outside the shop. Pier does not use the price list for it.`, `${nextStep(c, order, true)} If it is not in Pantry and the buyer paid in USD, you can instead open the sales order and choose Price this order; Pier then enters it.`);
  if (sale.amounts && sale.amounts.currency !== 'USD') throw new Held(`${sale.amounts.currency} ${amountText(sale.amounts.total)} was paid for ${order.reference}. Pier enters only USD sales and does not convert this one.`, nextStep(c, order));
}

/** What the buyer paid in USD for the whole sale, what the shop paid back, and what is on the bill beside the goods. Nothing for other orders. */
function receipt(c: Context, order: Row) {
  if (order.outsideSale) return order.outsideSale.amounts?.currency === 'USD' ? { total: amount(order.outsideSale.amounts.total), refunds: order.outsideSale.refunds as Row[], waiting: [] as Row[],
    extras: (order.charges ?? []).map((charge: Row) => ({ description: `${charge.kind === 'freight' ? 'Freight' : 'Handling'} · ${order.reference}`, value: amount(charge.amount) })) as { description: string; value: bigint }[] } : null;
  if (!isCheckout(c, order) || !order.channelCharges || order.total === null) return null;
  return { total: checkoutTotal(order), refunds: (order.channelRefunds?.paid ?? []) as Row[], waiting: (order.channelRefunds?.waiting ?? []) as Row[], extras: checkoutExtras(order) };
}

/** A parcel's part of what was paid for the whole sale. The parts of all parcels come to exactly that, with the postage in the first. */
export function parcelShares(c: Context, order: Row, shipment: Row) {
  const before = new Map<string, bigint>(), parcels = c.s.shipments.filter(s => s.orderId === order.id);
  // The shop's unit prices are rounded to six places. The goods of a checkout come to whole cents all the same.
  const cents = order.outsideSale ? null : allocate(toCents(amount(order.total)), order.lines.map((l: Row) => amount(l.lineTotal)));
  for (const parcel of parcels) {
    const shares = parcel.lines.map((line: Row) => {
      const index = order.lines.findIndex((l: Row) => l.id === line.orderLineId), ordered = order.lines[index], whole = decimal(ordered.quantity), total = cents ? cents[index] : amount(ordered.lineTotal);
      const from = before.get(ordered.id) ?? 0n, to = from + decimal(line.quantity);
      before.set(ordered.id, to);
      return { line, value: share(total, to, whole) - share(total, from, whole) };
    });
    if (parcel.id === shipment.id) return { lines: shares as { line: Row; value: bigint }[], extras: parcel === parcels[0] ? receipt(c, order)?.extras ?? [] : [] };
  }
  return { lines: [], extras: [] };
}
const all = (values: bigint[]) => values.reduce((n, value) => n + value, 0n);
const parcelTotal = (c: Context, order: Row, shipment: Row) => {
  const { lines, extras } = parcelShares(c, order, shipment);
  return all([...lines, ...extras].map(l => l.value));
};
/** Whether the invoice of a parcel is its part of what the buyer paid, instead of its goods at their price in Pier. */
export const paidInFull = (c: Context, order: Row) => Boolean(receipt(c, order));
/** The shop said that nothing was paid for these goods, so there is no sale to enter. */
export const nothingPaid = (c: Context, order: Row, shipment: Row) => !order.notPaidHere && paidInFull(c, order) && parcelTotal(c, order, shipment) === 0n;

/** The refunds the shop told, as credits on the invoices of the parcels that carry the money. */
export function planShopRefunds(c: Context, connection: Row, { add }: JobPlanner) {
  for (const order of c.s.orders) {
    const sale = receipt(c, order);
    if (!sale || !sale.refunds.length && !sale.waiting.length) continue;
    const parcels = c.s.shipments.filter(s => s.orderId === order.id);
    if (!parcels.length || enteredFromStall(c.s, connection, order, '') || writtenInPier(c, order) && !parcels.some(s => parcelInvoiceSent(c, connection, s.id))) continue;
    const source = (refund: Row): Row => ({ id: refund.id, version: 1, orderId: order.id, createdAt: refund.at });
    const hold = (refund: Row, reason: string, fix: string, wait?: Wait) => add(`credit:${refund.id}`, 'credit', source(refund), 'order', bookReference('CR', sha256(refund.id)), () => { throw new Held(reason, fix, wait); });
    const paid = (refund: Row) => `USD ${amountText(refund.amount)}`, sent = (refund: Row) => c.s.bookJobs.filter(j => j.attempted && (j.key === `credit:${refund.id}` || String(j.key).startsWith(`credit:${refund.id}:`)));
    for (const refund of sale.waiting) hold(refund, `${paid(refund)} is on its way back to the buyer of ${order.reference}, but ${refund.unrecorded ? 'nobody has recorded it on the order in Stall yet' : 'the refund is not finished yet'}.`, refund.unrecorded ? 'Record it on the order in Stall. Pier then enters it.' : 'Nothing to do now. Pier enters it once Stall says that it went through.', 'notice');
    // A refund that never reached the buyer takes nothing off the sale, unless its credit has gone out already.
    const refunds = sale.refunds.filter(refund => !refund.failed || sent(refund).length);
    for (const refund of refunds.filter(r => r.failed)) add(`failed:${refund.id}`, 'credit', source(refund), 'order', bookReference('CR', sha256(refund.id)), () => {
      throw new Held(`A refund of ${paid(refund)} on ${order.reference} failed after Pier had entered it. The money is back with the shop, but Pantry still has the credit ${sent(refund).map(j => j.reference).join(', ')}.`, 'If the shop has paid the buyer again since and that refund waits here too, decide both together: its line says how. If not, issue one invoice in Pantry for that amount to the same customer, apply the credit to it and choose Skip.');
    });
    const returned = parcels.map(parcel => all(c.s.returns.filter(r => r.shipmentId === parcel.id).map(r => amount(c.s.bookJobs.find(j => j.key === `credit:${r.id}` && j.attempted)?.total ?? '0'))));
    // An earlier Pier entered this order: what it lacked may stand in Pantry by hand, so no credit is made on it unseen.
    if (!order.outsideSale && enteredEarlier(c, order)) {
      if (all(returned) !== all(refunds.map(r => amount(r.amount)))) for (const refund of refunds) hold(refund, `${paid(refund)} was paid back on ${order.reference}. An earlier version of Pier entered this order without its postage, and credited goods that came back, not the money.`, `Add up what Pantry holds for this order and compare it with the USD ${amountText(money(sale.total))} paid, less all refunds. Correct only what is left, once, and choose Skip.`, 'older');
      continue;
    }
    let waits: unknown; try { heldSale(c, order); } catch (error) { waits = error; }
    if (waits) { for (const refund of refunds) hold(refund, `${paid(refund)} was paid back on ${order.reference}. Pier has not entered this sale, so it enters no credit either.`, `Settle the sale first; its own line here says how. After that, ${SETTLE_CREDIT}`); continue; }
    // A person entered this sale, so the credit is theirs too.
    if (parcels.some(parcel => invoiceJob(c, parcel.id)?.resolvedBy)) { for (const refund of refunds) hold(refund, `${paid(refund)} was paid back on ${order.reference}, which a person settled in the review queue.`, `If this credit is still missing, ${SETTLE_CREDIT}`); continue; }
    const open = order.lines.some((l: Row) => decimal(l.quantity) > decimal(l.dispatched) + decimal(l.cancelled));
    // An earlier Pier credited a returned parcel by itself. That money is not credited a second time.
    const billed = parcels.map(parcel => parcelTotal(c, order, parcel));
    // Money for goods that never left was never entered as a sale, so it needs no credit either.
    const settled = sale.total - all(billed) + all(returned), above = (n: bigint) => n > settled ? n - settled : 0n, room = all(billed) - all(returned);
    let told = 0n;
    for (const refund of refunds) {
      const from = above(told), to = above(told += amount(refund.amount));
      if (c.s.bookJobs.some(j => j.key === `credit:${refund.id}` && j.resolvedBy)) continue;
      if (open) { hold(refund, `${paid(refund)} was paid back on ${order.reference}, but part of it has not left yet.`, 'Send or cancel the rest. Pier then enters what this refund takes off the sale.', 'notice'); continue; }
      // The credit of a refund that failed still fills the invoices, so this one has no place on them.
      if (to > room && !sent(refund).length) { hold(refund, `${paid(refund)} was paid back on ${order.reference}. A refund before it failed, but its credit still stands in Pantry, so the two together are more than Pier entered for this sale.`, 'Look in Pantry for the credit of the refund that failed. If nobody has taken it back, it counts for this refund: correct only a difference between the two amounts, and choose Skip on both lines. If somebody has, credit this refund in Pantry yourself, once, and choose Skip.'); continue; }
      let start = 0n;
      parcels.forEach((parcel, index) => {
        const end = start + billed[index] - returned[index], value = (to < end ? to : end) - (from > start ? from : start);
        start = end;
        if (value > 0n) add(`credit:${refund.id}:${parcel.id}`, 'credit', source(refund), 'order', bookReference('CR', sha256(`${refund.id}:${parcel.id}`)), () => refundCredit(c, connection, order, parcel, refund, value));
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
  if (priceNotNamed(c, order)) throw new Held(`Goods of ${order.reference} came back. Its price in Pier is not what the buyer paid, so Pier credits nothing.`, `If nothing was paid back, choose Skip. If the buyer got money back, ${SETTLE_CREDIT}`);
}

/** Goods of a shop sale came back. Their cost returns to stock; the money waits for the shop's word. */
export function planShopReturn(c: Context, order: Row, returned: Row, reference: string, { add, leave }: JobPlanner) {
  leave(`credit:${returned.id}`, 'credit', returned, 'return', reference, 'Goods that come back are no refund. Pier enters the refund that the shop tells.');
  const parcels = new Set(c.s.shipments.filter(s => s.orderId === order.id).map(s => s.id));
  const waiting = c.s.returns.filter(r => parcels.has(r.shipmentId) && !c.s.bookJobs.some(j => j.key === `credit:${r.id}` && j.attempted));
  const place = waiting.findIndex(r => r.id === returned.id), { amounts, refunds } = order.outsideSale ?? { amounts: order.channelCharges, refunds: (order.channelRefunds?.paid ?? []).filter((r: Row) => !r.failed) };
  if (place < 0 || place < refunds.length || amounts && !amount(amounts.total)) return;
  add(`uncredited:${returned.id}`, 'credit', returned, 'return', reference, () => {
    throw new Held(`Goods of ${order.reference}${order.outsideSale ? ', sold outside the shop,' : ''} came back. Nobody has said that money was paid back, so the sale stays whole.`, `If nothing was paid back, choose Skip. ${order.outsideSale ? `If your Stall can tell Pier about the refund, record it there. If the buyer got money back and Stall cannot tell Pier, ${SETTLE_CREDIT}` : 'If the buyer gets money back, refund it in Stall. Pier reads that within a few minutes and enters it.'}`, 'notice');
  });
}
