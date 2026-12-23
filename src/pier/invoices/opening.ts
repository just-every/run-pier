import { fail, get, id, text, type Context, type Row } from '../model';
import { amount, money } from '../money';
import { isoDay, latestToday } from '../sales-quotes';
import { append, records } from './state';

/** An invoice the customer already holds from an earlier system, with what is still
 * open on it. It keeps its own number, moves no stock and claims no sale here. */
export function openingInvoice(c: Context, p: any): Row {
  const customer = get(c.s, 'parties', p.customerId);
  if (customer.kind !== 'customer') fail('CUSTOMER', 'Choose a customer.');
  const reference = text(p.number, 'Invoice number the customer has'), system = text(p.system, 'System that issued it');
  if (reference.length > 60) fail('INVOICE_NUMBER', 'Use the invoice number as it was issued, at most 60 characters.');
  // A mistaken entry is voided and brought again under the number the customer has.
  if (records(c.s, 'invoices').some(r => r.reference.toLowerCase() === reference.toLowerCase() && !(r.policy === 'opening' && r.status === 'voided'))) fail('INVOICE_NUMBER', `${reference} is already in Pier.`);
  const date = isoDay(p.invoiceDate, 'Invoice date'), dueDate = isoDay(p.dueDate, 'Due date');
  if (date > latestToday(c.now)) fail('INVOICE_DATE', 'An invoice from an earlier system was issued today or before.');
  if (dueDate < date) fail('INVOICE_DATE', 'The due date is on or after the invoice date.');
  if (typeof p.openAmount !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(p.openAmount) || amount(p.openAmount) <= 0n) fail('INVOICE_AMOUNT', 'Enter what is still open in USD, for example 352.00.');
  const open = money(amount(p.openAmount));
  return append(c, 'invoices', {
    reference, orderId: null, shipmentId: null, customerId: customer.id, customer: structuredClone(customer),
    salesRepId: null, salesRep: null, policy: 'opening', date, invoiceDate: date, dueDate, terms: { kind: 'opening' },
    currency: 'USD', usdRate: '1', usdTotal: open, subtotal: open, total: open, charges: [],
    lines: [{ id: id(), description: `Open balance of ${reference} from ${system}`, amount: open }],
    tax: { status: 'included', source: `Charged on the original invoice in ${system}`, amount: money(0n), lines: [] },
    opening: { system, recordedBy: c.actor.id, at: c.now },
    status: 'authorized', authorizedAt: c.now, authorizedBy: c.actor.id,
    ledger: { status: 'opening-balance', reason: `The sale is in the books of ${system}.` },
  });
}
