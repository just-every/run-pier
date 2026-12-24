import { companyCurrency } from './business';
import { currencyCode } from './import-currency';
import { decimal, fail, format, get, id, Problem, text, type Context, type Row, type State } from './model';
import { allocate, amount, CENT, money, MONEY_SCALE } from './money';
import { retainUsdTotal, UNPRICED } from './pricing';
import { saleEntry } from './books/sale-entry';

// A shop also sells in other places: at a market, on another platform. Its key enters such a sale so the goods leave the
// one shelf. The sale has one id, the same here and in the shop's own bookkeeping export, and is worth what the buyer
// paid. Until the shop says so the amount is unknown. The price list never stands in for it.

type Told = { currency: string; lines: { itemId: string; paid: string }[]; postage: string | null; goods: string; total: string };
export type OutsideSale = { id: string; explicit: boolean; lines: Row[]; amounts: Told | null; entered?: Row };

export const SALE_COMMAND = 'stall-elsewhere-';
const COMMAND = /^stall-elsewhere-([a-f0-9]{32})[a-f0-9]{32}(?:@.*)?$/, SALE = /^E-([a-f0-9]{32})$/;
/** The shop reserves the goods of an exchange with a command of this kind. */
export const isExchangeCommand = (commandId: string) => commandId.startsWith('stall-exchange-');
export const saleOf = (commandId: string) => { const known = COMMAND.exec(commandId)?.[1]; return known && `E-${known}`; };
/** The start of every command id that belongs to this sale. */
export const saleCommands = (saleId: unknown) => { const part = SALE.exec(String(saleId))?.[1]; return part && SALE_COMMAND + part; };

/** An amount with its cents and no more places than it needs. */
function plain(value: bigint) {
  const [whole, places] = money(value).split('.');
  return `${whole}.${places.replace(/0+$/, '').padEnd(2, '0')}`;
}
const sum = (values: bigint[]) => values.reduce((n, value) => n + value, 0n);
const perItem = (lines: Row[], value: (line: Row) => bigint) => {
  const all = new Map<string, bigint>();
  for (const line of lines) all.set(line.itemId, (all.get(line.itemId) ?? 0n) + value(line));
  return all;
};
const matches = (a: Map<string, bigint>, b: Map<string, bigint>) => a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);

function told(currency: string, paid: Map<string, bigint>, postage: bigint | null): Told {
  const goods = sum([...paid.values()]);
  return { currency, lines: [...paid].sort(([a], [b]) => a < b ? -1 : 1).map(([itemId, value]) => ({ itemId, paid: plain(value) })),
    postage: postage === null ? null : plain(postage), goods: plain(goods), total: plain(goods + (postage ?? 0n)) };
}
const same = (a: Told | null, b: Told | null) => JSON.stringify(a) === JSON.stringify(b);

function cash(value: unknown, currency: string, name: string) {
  const paid = decimal(value) * (MONEY_SCALE / 1000000n);
  if (currency === 'USD' && paid % CENT) fail('SALE_AMOUNT', `${name} must be whole cents.`);
  return paid;
}
/** What the buyer paid in all for each item, with the postage, in the currency they paid in. */
function readAmounts(value: any, lines: Row[]): Told {
  if (!value || typeof value !== 'object' || !Array.isArray(value.lines)) fail('SALE_AMOUNT', 'Give amounts as null when nobody knows them, or as currency, lines and postage.');
  const currency = currencyCode(value.currency, 'This sale'), paid = new Map<string, bigint>();
  for (const line of value.lines) {
    if (paid.has(line?.itemId)) fail('SALE_AMOUNT', 'Give one paid amount for each item.');
    paid.set(String(line?.itemId), cash(line?.paid, currency, 'The amount paid for an item'));
  }
  if (new Set(lines.map(line => line.itemId)).size !== paid.size || lines.some(line => !paid.has(line.itemId))) fail('SALE_AMOUNT', 'Give the amount paid for every item of this sale and for no other. An item given away is 0.00.');
  return told(currency, paid, cash(value.postage, currency, 'The postage paid'));
}

/** The connected shop behind this command, if there is one. */
export const shopOf = (c: Context): Row | undefined => c.backgroundPolicy?.collection === 'channels' ? c.s.channels.find(ch => ch.id === c.backgroundPolicy!.id && ch.provider === 'stall') : undefined;
/** Nobody else enters or corrects an outside sale. */
function shop(c: Context): Row {
  return shopOf(c) ?? fail('OUTSIDE_SALE', 'Only a connected shop enters its outside sales, with its own key.');
}
/** The owner's own yes that this shop may state money. A key that was made for stock does not have it. */
const mayTellAmounts = (channel: Row) => Boolean(channel.stallLink?.amounts);
function needsYes(channel: Row) {
  if (!mayTellAmounts(channel)) throw new Problem('SALE_PERMISSION', 'The owner has not let this shop say what was paid. Nothing was changed. In Pier, open Channels, choose the Stall connection and select Let Stall say what was paid. Until then a sale can be entered with amounts null.', null, 403);
}
const enteredBy = (order: Row, channel: Row) => order.routing?.source === `channel:${channel.id}`;

/** Reads the sale in a new order, or nothing for an ordinary one. Finds it when this shop entered it before. */
export function outsideSale(c: Context, p: any): OutsideSale | undefined {
  const derived = c.backgroundPolicy?.collection === 'channels' ? saleOf(c.commandId) : undefined;
  if (p.outsideSale === undefined && !derived) return;
  const channel = shop(c), explicit = p.outsideSale !== undefined, saleId = explicit ? p.outsideSale?.id : derived;
  if (explicit) {
    if (!SALE.test(String(saleId)) || saleId !== derived) fail('SALE_ID', `Send a sale as command ${SALE_COMMAND} and 64 characters, with the sale id E- and the first 32 of them.`);
    if (text(p.channel, 'The place of the sale') === 'stall') fail('OUTSIDE_SALE', 'Name the place where this sale was made. The shop’s own orders are not outside sales.');
    if (p.currency !== undefined || p.lines.some((line: any) => line.price !== null) || new Set(p.lines.map((line: any) => line.itemId)).size !== p.lines.length)
      fail('SALE_LINES', 'Give each item one line with price null. What was paid stands in outsideSale.amounts.');
  }
  const amounts = explicit ? p.outsideSale.amounts === null ? null : readAmounts(p.outsideSale.amounts, p.lines) : amountsOfLines(p.lines, p.currency);
  if (explicit && amounts) needsYes(channel);
  const entered = c.s.orders.find(order => order.outsideSale?.id === saleId && enteredBy(order, channel));
  if (entered && (!matches(perItem(entered.lines, line => decimal(line.quantity)), perItem(p.lines, line => decimal(line.quantity, true))) || amounts && !same(amounts, entered.outsideSale.amounts)))
    fail('SALE_CONFLICT', `${entered.reference} is this sale already, with other goods or another amount. Nothing was changed. Compare it, and tell a corrected amount with order.outsideAmounts.`, { orderId: entered.id, reference: entered.reference, amounts: entered.outsideSale.amounts });
  return { id: saleId, explicit, lines: p.lines, amounts, entered };
}
/** A shop that does not send `outsideSale` yet prices every line in full, or says nothing about the amount. */
function amountsOfLines(lines: Row[], currency: string | undefined): Told | null {
  if (lines.some(line => typeof line.price !== 'string')) return null;
  return told(currency ?? 'USD', perItem(lines, line => decimal(line.quantity) * decimal(line.price)), null);
}

/** Marks a new order as this sale and, in the current contract, prices it with what was paid. */
export function recordOutsideSale(c: Context, order: Row, sale: OutsideSale, currencyTold: boolean) {
  order.outsideSale = { id: sale.id, amounts: sale.amounts, refunds: [] };
  // The name under which the shop's own export enters the same sale in the books.
  order.channelOrderId = sale.id;
  if (sale.explicit) applyAmounts(c, order, sale.amounts);
  // Nobody said what was paid, so nobody said in which currency either.
  else if (!sale.amounts && !currencyTold) order.currency = null;
}

/** Each line keeps exactly what was paid for it; the unit price beside it is rounded to six places. */
function applyAmounts(c: Context, order: Row, amounts: Told | null) {
  const own = companyCurrency(c.s), rate = order.currency === amounts?.currency ? order.usdRate : undefined;
  // Pier values US dollars and the company's own currency. Another one is kept as told and never converted.
  const valued = amounts && ['USD', own.currency].includes(amounts.currency) ? amounts : null;
  order.outsideSale.amounts = amounts;
  order.currency = amounts?.currency ?? null;
  for (const field of ['usdRate', 'usdTotal', 'charges']) delete order[field];
  if (valued && valued.currency !== 'USD') order.usdRate = rate ?? own.usdRate;
  for (const itemId of new Set(order.lines.map((line: Row) => line.itemId))) {
    const lines = order.lines.filter((line: Row) => line.itemId === itemId), quantities = lines.map((line: Row) => decimal(line.quantity));
    const parts = valued && allocate(amount(valued.lines.find(line => line.itemId === itemId)!.paid), quantities);
    lines.forEach((line: Row, index: number) => {
      if (!parts) return Object.assign(line, UNPRICED);
      const price = format((parts[index] * 2n / quantities[index] + 1n) / 2n);
      Object.assign(line, { price, lineTotal: money(parts[index]), pricingStatus: 'priced',
        priceSnapshot: { source: 'paid', price, currency: valued!.currency, priceList: null, actorId: c.actor.id, commandId: c.commandId, at: c.now } });
    });
  }
  if (valued?.postage && amount(valued.postage)) order.charges = [{ id: id(), kind: 'freight', description: 'Postage', amount: money(amount(valued.postage)), taxable: false }];
  order.pricingStatus = valued ? 'priced' : 'unpriced';
  order.total = valued ? money(amount(valued.goods)) : null;
  retainUsdTotal(order);
}

/** This shop's own sale. One entered before Pier kept sale ids is known by the command that entered it, which the shop's door has checked. */
function ownSale(c: Context, p: any): Row {
  const channel = shop(c), order = get(c.s, 'orders', p.orderId);
  if (!enteredBy(order, channel)) throw new Problem('STALL_KEY', 'This order was not entered by this shop.', null, 403);
  needsYes(channel);
  if (!SALE.test(String(p.saleId)) || order.outsideSale && order.outsideSale.id !== p.saleId) fail('SALE_ID', 'This sale id does not belong to this order. Nothing was changed.');
  if (!order.outsideSale) {
    order.outsideSale = { id: p.saleId, amounts: fromPriceList(order) ? null : amountsOfLines(order.lines, order.currency), refunds: [] };
    order.channelOrderId = p.saleId;
    order.version++;
  }
  return order;
}
/** An outside sale from before Pier kept sale ids, which took its price from the list because nobody said what was paid. */
export const fromPriceList = (order: Row) => !order.outsideSale && order.lines.some((line: Row) => line.priceSnapshot?.source === 'priceList' && String(line.priceSnapshot.commandId).startsWith(SALE_COMMAND));

export function outsideSaleCommands(c: Context, type: string, p: any): Row | undefined {
  if (type === 'order.outsideAmounts') return correctAmounts(c, ownSale(c, p), p);
  if (type === 'order.outsideRefund') return recordRefund(c, ownSale(c, p), p.refund);
}

/** The shop says what was paid, or corrects it, while nothing of this sale has gone to the books. */
function correctAmounts(c: Context, order: Row, p: any): Row {
  const sale = order.outsideSale, amounts = readAmounts(p.amounts, order.lines);
  if (same(amounts, sale.amounts)) return order;
  const entry = saleEntry(c.s, order);
  if (order.lines.some((line: Row) => line.priceSnapshot?.source === 'reviewed')) fail('SALE_PRICED_IN_PIER', `A person has priced ${order.reference} in Pier. Nothing was changed.`, { orderId: order.id });
  if (!entry.correctable) fail('SALE_POSTED', `${order.reference} has gone to the books already, or a person has dealt with it there. Nothing was changed. Correct it in the books.`, { orderId: order.id, entry, amounts: sale.amounts });
  if (sale.refunds.length && (amounts.currency !== sale.amounts.currency || amount(amounts.total) < refunded(order))) fail('SALE_REFUNDED', `More than this was already paid back on ${order.reference}. Nothing was changed.`, { orderId: order.id });
  sale.history = [...(sale.history ?? []), { amounts: sale.amounts, total: order.total, currency: order.currency, until: c.now, commandId: c.commandId }];
  applyAmounts(c, order, amounts);
  // What Books had prepared for the old amount is made anew from this one.
  for (const job of c.s.bookJobs.filter(j => j.kind === 'invoice' && j.sourceKind === 'order' && j.sourceId === order.id && !j.enteredBy))
    Object.assign(job, { document: null, total: null, status: 'review', reason: 'The shop has just told Pier what was paid.', fix: 'Nothing to do. Pier prepares it again on the next sync.', resolution: undefined, version: job.version + 1 });
  order.version++;
  return order;
}

const refunded = (order: Row) => sum(order.outsideSale.refunds.map((refund: Row) => amount(refund.amount)));
/** Money the shop paid back. Goods that come back say nothing about money, so only the shop's word counts. */
function recordRefund(c: Context, order: Row, refund: any): Row {
  const sale = order.outsideSale, number = Number(String(refund?.id).startsWith(`R-${sale.id}-`) && String(refund.id).slice(sale.id.length + 3));
  if (!Number.isSafeInteger(number) || number < 1 || refund.id !== `R-${sale.id}-${number}`) fail('REFUND_ID', `A refund of this sale is called R-${sale.id}- and its number, from 1 up.`);
  if (!sale.amounts) fail('SALE_AMOUNT_UNKNOWN', `Nobody has said what was paid for ${order.reference}. Tell that first with order.outsideAmounts.`, { orderId: order.id });
  const currency = currencyCode(refund.currency, 'This refund'), back = cash(refund.amount, currency, 'The refund'), known = sale.refunds[number - 1];
  if (known) {
    if (known.currency !== currency || amount(known.amount) !== back) fail('REFUND_CONFLICT', `${refund.id} is recorded with another amount. Nothing was changed.`, { orderId: order.id, refund: known });
    return order;
  }
  if (number !== sale.refunds.length + 1) fail('REFUND_SEQUENCE', `The next refund of this sale is R-${sale.id}-${sale.refunds.length + 1}. Tell refunds in their order.`, { expected: `R-${sale.id}-${sale.refunds.length + 1}` });
  if (!back || currency !== sale.amounts.currency || refunded(order) + back > amount(sale.amounts.total)) fail('REFUND_AMOUNT', `A refund is more than zero, in ${sale.amounts.currency}, and all refunds together stay within the ${sale.amounts.total} paid.`);
  sale.refunds = [...sale.refunds, { id: refund.id, amount: plain(back), currency, at: c.now }];
  order.version++;
  return order;
}

/** What the shop's key reads about outside sales: how to tell them, who enters them in the books, and which goods came back. Its own only. */
export function shopSales(s: State, channel: Row) {
  const books = s.bookConnections.find(r => r.enabled), parcels = new Map(s.shipments.filter(sh => { const order = s.orders.find(o => o.id === sh.orderId); return order && enteredBy(order, channel); }).map(sh => [sh.id, sh]));
  return {
    sales: { contract: 1, mayTellAmounts: mayTellAmounts(channel), enteredBy: books ? books.stallSales ?? 'pier' : null, bookCurrency: books?.bookCurrency ?? null, exportDays: books?.stallPeriods ?? [] },
    returns: s.returns.filter(r => parcels.has(r.shipmentId)).map(r => ({ id: r.id, orderId: parcels.get(r.shipmentId)!.orderId, shipmentId: r.shipmentId, itemId: r.itemId, quantity: r.quantity, status: r.status, createdAt: r.createdAt })),
  };
}
/** The order as this shop reads it. Another shop's sale keeps its identity and amounts to itself. */
export function shopOrder<T extends Record<string, any>>(s: State, channel: Row, view: T): T {
  if (!view.outsideSale) return view;
  const { id, amounts, refunds } = view.outsideSale, order = s.orders.find(o => o.id === view.id);
  return { ...view, ...(enteredBy(view as any, channel) ? { outsideSale: { id, amounts, refunds, ...(order ? { entry: saleEntry(s, order) } : {}) } } : { outsideSale: undefined, channelOrderId: undefined }) };
}
