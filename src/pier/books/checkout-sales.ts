import type { Context, Row } from '../model';
import { amount, amountText, money, toCents } from '../money';
import { fromPriceList, isExchangeCommand } from '../outside-sales';
import { Held } from './jobs';
import { settleSale } from './settle-once';
import { fromStall, stallSaleInBooks } from './stall-sales';

// An order from the shop's own checkout, paid in USD. The buyer paid for goods, postage and downloads together, and the
// shop says in its order what that was and what it paid back. Pier enters exactly that, or leaves the sale to a person.

/** From the shop's own checkout: not a sale made in another place, whichever version of Pier took it in. */
export const isCheckout = (c: Context, order: Row) => !order.outsideSale && !fromPriceList(order) && fromStall(c.s, order);
/** Goods the shop sends for goods that came back. An earlier Pier kept only the command that priced them. */
export const isExchange = (order: Row) => Boolean(order.exchange) || order.lines.some((line: Row) => isExchangeCommand(String(line.priceSnapshot?.commandId)));
/** An invoice with what the buyer paid in all, unlike those that an earlier Pier made of the goods alone. */
export const WHOLE = 'receipt';
export const invoiceJob = (c: Context, parcelId: string) => c.s.bookJobs.find(j => j.key === `invoice:${parcelId}`);
const goodsOnly = (job?: Row) => Boolean(job?.attempted && job.document?.covers !== WHOLE);
/** An earlier Pier sent an invoice of this order. It left out postage, and a person may have corrected it in Pantry since. */
export const enteredEarlier = (c: Context, order: Row) => c.s.shipments.some(s => s.orderId === order.id && goodsOnly(invoiceJob(c, s.id)));

const more = (charges: Row) => amount(charges.postage) + amount(charges.downloads);
/** What stands beside the goods on the invoice of the first parcel. */
export const checkoutExtras = (order: Row) => ([['Postage', order.channelCharges?.postage], ['Downloads', order.channelCharges?.downloads]] as const)
  .flatMap(([name, value]) => value && amount(value) ? [{ description: `${name} · ${order.reference}`, value: amount(value) }] : []);
export const checkoutTotal = (order: Row) => toCents(amount(order.total)) + more(order.channelCharges);

/** Why Pier leaves this checkout order to a person, or nothing when its receipt is complete and Pier may enter it. */
export function heldCheckout(c: Context, order: Row) {
  if (isExchange(order)) throw new Held(`${order.reference} sends goods in exchange. The shop has told no payment for it, and the sale stands on the first order.`, 'If nothing more was paid for the exchange, choose Skip. If the buyer paid a difference, enter that in Pantry yourself, once, and choose Skip.', 'notice');
  const charges = order.channelCharges, number = stallSaleInBooks(c.s, order).enteredAs?.number;
  if (order.notPaidHere) throw new Held(`${order.reference} ${order.notPaidHere}. No money came in for it, so Pier enters no sale.`, 'If no entry is due, choose Skip. If one is, enter it in Pantry yourself, once, and choose Skip.', 'notice');
  if (!charges) throw new Held(`Pier has not read ${order.reference} from the shop yet, so it does not know the postage, the tax or what was paid back.`, `Pier reads the shop every minute and then prepares this sale by itself. If this line stays, open Channels and check the Stall connection. If the connection works and the line is still here after an hour, enter the sale yourself. ${settleSale(number)}`, 'notice');
  if (amount(charges.tax) || order.taxInside) throw new Held(`${order.reference} was paid with ${order.taxInside ? 'sales tax inside its prices' : `USD ${amountText(charges.tax)} sales tax`}. Pier enters only sales without tax.`, `${settleSale(number)} To have later sales entered with their tax, choose Entered from Stall’s sales export under Paid Stall sales in Books settings. Then record the export only from the day that Books, Ledger connection shows.`);
  if (enteredEarlier(c, order) && more(charges)) throw new Held(`An earlier version of Pier entered part of ${order.reference} without its postage. The buyer paid USD ${amountText(money(checkoutTotal(order)))} in all.`, 'Add up what Pantry holds for this order, from Pier, from Stall’s export and by hand. Enter only what is missing, once, and choose Skip on each of its parcels here.');
}
