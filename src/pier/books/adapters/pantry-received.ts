import { pantryClient, PantryRefusal } from './pantry-client';
import { cents, usd, type BookDocument, type BookResult } from './types';

type Client = ReturnType<typeof pantryClient>;
const refuse = (message: string) => Object.assign(new PantryRefusal(message, 409), { safeCreationRefusal: true });

/** A payment received on an invoice written in Pier, found again by its own reference. */
export async function readReceived(client: Client, doc: BookDocument): Promise<BookResult | null> {
  const rows = (await client.request('payments?reference=' + encodeURIComponent(doc.reference))).payments;
  if (!Array.isArray(rows)) throw new PantryRefusal('Pantry did not return payment records. Check the Pantry connection.', 502);
  const row = client.matching(rows, r => r.reference === doc.reference);
  if (!row) return null;
  if (row.direction !== 'received' || row.bank_account_id !== doc.settles!.bankAccountId || row.payment_date !== doc.date || BigInt(row.amount_cents) !== cents(doc.total))
    throw new PantryRefusal('The payment with this Pier reference differs in Pantry. Review its amount, date and account there.', 409);
  const allocated = row.allocations.reduce((n: bigint, a: any) => n + BigInt(a.amount_cents), 0n);
  return { id: row.id, status: row.reversal_id ? 'reversed' : 'posted', allocated: usd(allocated), unallocated: usd(BigInt(row.amount_cents) - allocated) };
}

export async function postReceived(client: Client, doc: BookDocument): Promise<BookResult> {
  const settles = doc.settles!, known = await readReceived(client, doc);
  if (known) return known;
  const invoice = client.matching((await client.request('invoices?number=' + encodeURIComponent(settles.invoiceReference))).invoices, r => r.number === settles.invoiceReference);
  if (invoice?.status !== 'issued') throw refuse('The invoice this payment settles is not posted in Pantry yet. Pier enters the payment once it is.');
  const others = (await client.payments('invoice', invoice.id)).filter(p => !p.reversal_id && !String(p.reference).startsWith('PIER-PAY-'));
  if (others.length) throw refuse('Pantry already has a payment on this invoice that Pier did not enter. If it is the same money, choose Skip. If not, enter this payment in Pantry by hand, then choose Skip.');
  // A credit note entered first can leave less open than was paid. The rest stays as the customer's money.
  const open = BigInt(invoice.open_cents), value = cents(doc.total), applied = open < value ? open : value;
  try {
    await client.post('payments', { direction: 'received', contactId: invoice.customer_id, date: doc.date, amount: doc.total, bankAccountId: settles.bankAccountId, reference: doc.reference, memo: doc.note,
      ...(settles.method ? { method: settles.method } : {}), allocations: applied > 0n ? [{ targetId: invoice.id, amount: usd(applied) }] : [], post: true }, doc, 'received-payment');
  } catch (error) {
    if (error instanceof PantryRefusal && error.status < 500 && error.status !== 429) error.safeCreationRefusal = true;
    throw error;
  }
  return await readReceived(client, doc) ?? (() => { throw new PantryRefusal('Pantry did not confirm the payment. Check Pantry before continuing.', 502); })();
}

/** What to do about a payment withdrawn in Pier after it was sent. Pier cannot reverse it in Pantry. */
export function withdrawnOutcome(found: BookResult | null) {
  const done = !found ? 'Withdrawn in Pier. Pantry has no such payment.' : found.status === 'reversed' ? 'Withdrawn in Pier and reversed in Pantry.' : null;
  return done ? { status: 'skipped', reason: '', fix: '', resolution: done }
    : { status: 'review', reason: 'This payment was withdrawn in Pier but still counts in Pantry.', fix: 'Reverse the payment in Pantry, then choose Sync now here.' };
}
