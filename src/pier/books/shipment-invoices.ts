import type { Context, Row } from '../model';
import { amount, extended, money } from '../money';
import type { BookDocument } from './adapters/types';
import { dollars } from './dollars';
import { agreedDueDate } from './invoice-due';
import { bookReference } from './jobs';
import { isCheckout, WHOLE } from './checkout-sales';
import { heldSale, paidInFull, parcelShares } from './outside-sales';
import { stallSaleInBooks } from './stall-sales';

/** The invoice Pier makes for a parcel by itself, for orders whose invoices nobody writes in Pier. */
export function shipmentInvoice(c: Context, connection: Row, order: Row, shipment: Row): BookDocument {
  heldSale(c, order);
  if ((order.currency ?? 'USD') !== 'USD') throw new Error(`This order is in ${order.currency}; Pier posts only USD invoices to the ledger. Enter it there yourself.`);
  const customer = c.s.parties.find(p => p.id === order.customerId)!, account = connection.revenueAccountId;
  const billed = (l: Row, total: string) => ({ itemId: l.itemId, description: `${c.s.items.find(i => i.id === l.itemId)?.sku} · shipped ${l.quantity} · ${shipment.reference}`, quantity: '1', unitPrice: total, amount: total, account });
  const shares = paidInFull(c, order) ? parcelShares(c, order, shipment) : null;
  const lines: BookDocument['lines'] = shares ? shares.lines.filter(({ value }) => value).map(({ line, value }) => billed(line, dollars(money(value)))) : shipment.lines.map((l: Row) => {
    const ordered = order.lines.find((line: Row) => line.id === l.orderLineId);
    if (typeof ordered?.price !== 'string') throw new Error('This shipped order has no sales price. Open the sales order and choose Price this order; the invoice posts on the next sync.');
    const total = dollars(money(extended(l.quantity, ordered.price)));
    if (amount(total) === 0n) throw new Error('A zero-price shipment needs an accountant decision before invoicing.');
    return billed(l, total);
  });
  // What was paid beside the goods belongs to the whole order, so its first parcel carries it once.
  const extras = shares ? shares.extras : c.s.shipments.find(s => s.orderId === order.id)!.id !== shipment.id ? [] : (order.charges ?? []).map((charge: Row) => ({ description: `${charge.kind === 'freight' ? 'Freight' : 'Handling'} · ${order.reference}`, value: amount(charge.amount) }));
  for (const { description, value } of extras) if (value > 0n) {
    const total = dollars(money(value));
    lines.push({ description, quantity: '1', unitPrice: total, amount: total, account });
  }
  const date = shipment.createdAt.slice(0, 10), due = lines.reduce((n, l) => n + amount(l.amount), 0n);
  return {
    key: `invoice:${shipment.id}`, kind: 'invoice', date, ...agreedDueDate(customer, date, due), reference: bookReference('INV', shipment.id),
    party: { id: customer.id, name: customer.name, kind: 'customer' }, lines, total: dollars(money(due)),
    ...(order.customerPO ? { note: `Your order ${order.customerPO}` } : {}), ...stallSaleInBooks(c.s, order), ...(isCheckout(c, order) ? { covers: WHOLE } : {}),
  };
}
