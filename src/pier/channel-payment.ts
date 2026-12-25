import type { ChannelOrder, ChannelRefund } from './channels/adapters/types';
import { amount, money, toCents, usdText } from './money';
import { fail, text, type Context, type Row } from './model';

/** Only a connected Stall can attest to its Stripe-confirmed checkout payment. */
export function recordChannelPayment(c: Context, order: Row, evidence: any) {
  if (evidence === undefined) return;
  const channel = c.backgroundPolicy?.collection === 'channels'
    ? c.s.channels.find(ch => ch.id === c.backgroundPolicy!.id && ch.provider === 'stall') : undefined;
  if (!channel || order.channel !== 'stall') fail('CHANNEL_PAYMENT', 'Only the connected shop can record its confirmed Stripe payment.');
  if (evidence.provider !== 'stripe' || typeof evidence.reference !== 'string' || !/^pi_[A-Za-z0-9_]+$/.test(evidence.reference)
    || evidence.currency !== 'USD' || typeof evidence.amount !== 'string' || !/^\d+\.\d{2}$/.test(evidence.amount)
    || order.total === null || amount(evidence.amount) !== toCents(amount(order.total))
    || typeof evidence.paidAt !== 'string' || !Number.isFinite(Date.parse(evidence.paidAt)))
    fail('CHANNEL_PAYMENT', 'The shop payment must match this USD order and include its Stripe payment reference and confirmation date.');
  const payment = { provider: 'stripe', reference: evidence.reference, amount: evidence.amount, currency: 'USD', paidAt: evidence.paidAt, orderReference: text(evidence.orderReference, 'Shop order reference') };
  if (order.channelPayment && JSON.stringify(order.channelPayment) !== JSON.stringify(payment)) fail('CHANNEL_PAYMENT', 'This order already has different shop payment evidence. Review the shop payment before continuing.');
  order.channelPayment = payment;
}

/** Compare what the customer paid with all they owed: the goods in this order, then postage, tax and downloads. */
export function recordChannelCharges(c: Context, order: Row, source: ChannelOrder) {
  const { charges } = source;
  if (charges && order.total !== null) {
    const goods = amount(charges.goods) - amount(charges.discount), ordered = toCents(amount(order.total));
    const owed = goods + amount(charges.downloads) + amount(charges.postage) + amount(charges.tax);
    if (owed !== amount(charges.total))
      fail('CHANNEL_PAYMENT', `The customer paid ${usdText(charges.total)}, but this order's goods, postage and tax less its discount come to ${usdText(money(owed))}.`);
    if (goods !== ordered)
      fail('CHANNEL_PAYMENT', `The shop charged ${usdText(money(goods))} for these goods, but they come to ${usdText(money(ordered))} in Pier.`);
  }
  recordChannelPayment(c, order, source.payment);
  if (source.paidOn) order.channelPaidOn = source.paidOn;
  if (!charges) return;
  order.channelCharges = charges;
  for (const field of ['notPaidHere', 'taxInside'] as const) { if (source[field]) order[field] = source[field]; else delete order[field]; }
  recordChannelRefunds(c, order, source.refunds ?? []);
}

/** Refunds keep the order in which they went through, so a later one never moves the share of one that is in the books. */
function recordChannelRefunds(c: Context, order: Row, told: ChannelRefund[]) {
  const paid: Partial<Row>[] = structuredClone(order.channelRefunds?.paid ?? []);
  for (const refund of told) {
    const known = paid.find(row => row.id === refund.id);
    if (known && refund.status !== 'waiting') { if (refund.status === 'failed') known.failed = true; else delete known.failed; }
    else if (!known && refund.status === 'paid') paid.push({ id: refund.id, amount: refund.amount, currency: 'USD', at: refund.at ?? c.now });
  }
  const waiting = told.filter(refund => refund.status === 'waiting' && !paid.some(row => row.id === refund.id)).map(({ id, amount: value, at, unrecorded }) => ({ id, amount: value, currency: 'USD', at: at ?? c.now, ...(unrecorded ? { unrecorded } : {}) }));
  if (paid.length || waiting.length) order.channelRefunds = { paid, waiting };
  else delete order.channelRefunds;
}
