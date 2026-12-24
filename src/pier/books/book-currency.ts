import type { BookDocument } from './adapters/types';
import { PantryRefusal, type pantryClient } from './adapters/pantry-client';
import { SETTLE_CREDIT, settleSale } from './settle-once';

/** Pier's own amounts for sales. It converts nothing, so it enters them only in books kept in the same currency. */
const PIER = 'USD';

/** The currency Pantry keeps its books in, or null when this Pantry does not say. */
export async function readBookCurrency(client: ReturnType<typeof pantryClient>): Promise<string | null> {
  try {
    const { currency } = await client.request('sales-ledger');
    return typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : null;
  } catch (error) {
    // The credential may not ask, the version cannot answer, or the business is not set up. Any other failure passes.
    if (error instanceof PantryRefusal && [403, 404, 409].includes(error.status)) return null;
    throw error;
  }
}

/** An invoice, a credit to a customer, or money received for one. */
export const isSale = (doc: BookDocument) => ['invoice', 'credit', 'payment'].includes(doc.kind) && !doc.vendorCreditForReference;

/** Why this sale stays out of books kept in `currency`, or null when it may go in. */
export function currencyHold(currency: string | null, doc: BookDocument): { reason: string; fix: string } | null {
  if (currency === PIER) return null;
  const what = `${doc.kind === 'credit' ? 'a credit' : doc.kind === 'payment' ? 'a payment' : 'a sale'} of ${PIER} ${doc.total}`;
  if (!currency) return { reason: `Pantry did not say which currency it keeps these books in. This is ${what}, so Pier did not enter it.`,
    fix: 'In Pantry, finish setting up the business and update to 0.3.25 or later. Pier’s credential there needs Contacts, Invoices, Record external payments and Post approved sibling records. If one is missing, create a new credential and choose Reconnect Pantry. Then choose Sync now.' };
  return { reason: `Pantry keeps these books in ${currency}. This is ${what}. Pier converts nothing and did not enter it.`,
    fix: doc.kind === 'invoice' ? settleSale(doc.enteredAs?.number) : doc.kind === 'credit' ? `If this money was paid back, ${SETTLE_CREDIT}` : 'Look in Pantry for this payment first. If it is there, choose Skip. If not, enter it in Pantry yourself, once, and choose Skip.' };
}

/** Asked again right before a sale is sent: the connection or the books behind it may have changed since the plan was made. */
export async function requireBookCurrency(client: ReturnType<typeof pantryClient>, doc: BookDocument) {
  const hold = currencyHold(await readBookCurrency(client), doc);
  if (hold) throw Object.assign(new PantryRefusal(hold.reason, 409, hold.fix), { safeCreationRefusal: true, withheld: true });
}
