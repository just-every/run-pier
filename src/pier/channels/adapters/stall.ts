import type { Adapter, ChannelConfig, ChannelOrder, ChannelRefund, Listing } from './types';
import { ChannelFailure, request } from './http';

const dollars = (cents: number) => (cents / 100).toFixed(2);
const discount = (order: any, line: any): number => order.promotion?.lineDiscounts?.find((l: any) => l.sku === line.sku)?.discountCents ?? 0;
/** What the customer paid for one line, after its discount. */
const net = (order: any, line: any): number => line.quantity * line.unitCents - discount(order, line);
const sum = (lines: any[], cents: (line: any) => number) => lines.reduce((total: number, line: any) => total + cents(line), 0);

/** The refunds of an order as its own books count them. A draft has moved no money. */
function refunds(o: any): ChannelRefund[] {
  const status = (r: any) => r.status === 'succeeded' ? 'paid' : r.status === 'pending' ? 'waiting' : r.failedAt ? 'failed' : null;
  return [
    ...(o.refunds ?? []).flatMap((r: any) => { const known = status(r); return known ? [{ id: r.id, amount: dollars(r.amountCents), ...(r.startedAt ? { at: r.startedAt } : {}), status: known }] : []; }),
    // Refunded at Stripe, or taken back by the buyer's bank. It gets its own id once somebody records it on the order.
    ...(o.stripeRefunds ?? []).filter((r: any) => !r.failed).map((r: any) => ({ id: r.stripeId, amount: dollars(r.amountCents), at: r.at, status: 'waiting', unrecorded: true })),
  ] as ChannelRefund[];
}
/** Staff take cash, a check or a bank transfer themselves. Stall's feed then keeps `payment` back and sends their record of it. */
const paidWith = (o: any) => o.payment ?? (o.manualPayment ? { source: 'staff', paidAt: o.manualPayment.at } : undefined);
/** The orders that Stall's own sales export leaves out as well, because no money came in for them. */
const notPaidHere = (o: any) => o.payment.source === 'store_credit' ? 'was paid with store credit' : o.movedFrom ? 'was paid in another shop before it moved to Stall'
  : o.imported || o.analyticsExcluded === 'imported' ? 'is an old order that was moved into Stall' : o.test || o.analyticsExcluded === 'test' || o.payment.source !== 'staff' && /^cs_test_/.test(o.payment.sessionId ?? '') ? 'is a test order' : undefined;

// Older imports used this label when Stall supplied no buyer address.
export function hasStallBuyerCopy(source: ChannelOrder) {
  return !!source.customer && source.customer !== 'Erased Stall customer';
}

function order(o: any): ChannelOrder {
  const currency = o.currency.toUpperCase();
  // Downloads never reach the warehouse, so Pier's order does not hold them.
  const goods = o.lines.filter((l: any) => !l.digitalFile), downloads = o.lines.filter((l: any) => l.digitalFile);
  // The reservation already identifies the Pier customer, which can serve many buyers.
  const link = { externalId: o.id, reference: o.id, customer: '', currency, reservationId: o.reservation.id, ...(o.manualPayment ? { paidOn: o.manualPayment.receivedOn } : {}) };
  const lines = goods.map((l: any) => ({ externalId: l.sku, sku: l.sku, quantity: String(l.quantity) }));
  // Pier keeps sales in US dollars, so Stall reserves another currency's goods without their money.
  if (currency !== 'USD') return { ...link, lines };
  const elsewhere = notPaidHere(o);
  return {
    ...link, refunds: refunds(o), ...(elsewhere ? { notPaidHere: elsewhere } : {}), ...(o.includedTax ? { taxInside: true as const } : {}),
    // Stall's postage already has any postage discount taken off.
    charges: {
      goods: dollars(sum(goods, l => l.quantity * l.unitCents)), discount: dollars(sum(goods, l => discount(o, l))), downloads: dollars(sum(downloads, l => net(o, l))),
      postage: dollars(o.shippingCents ?? 0), tax: dollars(o.tax?.taxCents ?? o.movedFrom?.taxCents ?? 0), total: dollars(o.totalCents),
    },
    // Pier's order holds the goods, so its card payment is their share of the charge, as Stall itself records it.
    ...(o.payment.intentId ? { payment: { provider: 'stripe' as const, reference: o.payment.intentId, amount: dollars(sum(goods, l => net(o, l))), currency, paidAt: o.payment.paidAt, orderReference: o.id } } : {}),
    // One unit's price after the discount keeps six places when the cents do not divide.
    lines: goods.map((l: any, i: number) => ({ ...lines[i], price: (net(o, l) / l.quantity / 100).toFixed(net(o, l) % l.quantity ? 6 : 2) })),
  };
}

/** Stall answers 401 alike for a credential that ran out, was revoked or was not pasted whole. */
const credentialEnded = 'Stall did not accept this connection\'s credential: it ran out, was revoked or was not pasted whole. In Stall, open Settings → Agent access, set how many days a new credential should last and create it. Then choose Manage → Replace credentials here.';

/** Stall already reads Pier live and reserves paid orders through Pier's command door. */
export function createStallAdapter(config: ChannelConfig): Adapter {
  const read = async (path: string, authenticated = true) => {
    const { body } = await request(config.baseUrl + path, { signal: AbortSignal.timeout(10000), headers: { ...(authenticated ? { authorization: `Bearer ${config.credentials.accessToken}` } : {}), ...(config.credentials.devKey ? { 'x-rer-dev-key': config.credentials.devKey } : {}) } }, 'Stall read')
      .catch(error => { throw authenticated && error instanceof ChannelFailure && error.status === 401 ? new ChannelFailure(error.message, credentialEnded, 401) : error; });
    return body as any;
  };
  return {
    async listings(): Promise<Listing[]> {
      const state = await read('/api/stall/state');
      return state.products.filter((p: any) => p.value.active).map((p: any) => ({ externalId: p.id, sku: p.value.sku, title: p.value.name }));
    },
    async orders(): Promise<ChannelOrder[]> {
      const state = await read('/api/stall/state');
      // Payment and reservation stay with Stall. Never import an unpaid cart or
      // race its reservation request; link the existing Pier order by identity.
      return state.orders.map((o: any) => ({ ...o, payment: paidWith(o) })).filter((o: any) => o.payment && o.reservation?.id).map(order);
    },
    async stock(listing: Listing, quantity: string) {
      const catalogue = await read('/api/stall/catalogue', false);
      const observed = catalogue.items.find((i: any) => i.sku === listing.sku);
      if (!observed || observed.available !== quantity) {
        const difference = 'Stall live availability does not match this channel allocation. Check its Pier connection and warehouse scope.';
        throw new ChannelFailure(difference, difference);
      }
    },
  };
}
