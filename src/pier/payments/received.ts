import { fail, fresh, requireRole, text, type Context, type Row } from '../model';
import { amount, money } from '../money';
import { append, expireLinks, find, nativeBalance, records, requireNoCollection } from '../invoices/state';
import { isoDay, latestToday } from '../sales-quotes';

const methods = ['bank-transfer', 'check', 'cash', 'other'];

/** Money that reached the company outside Pier's own checkout. It counts only as
 * the owner's record of a named bank line, check or receipt, never as a guess. */
export function receivedPayments(c: Context, type: string, p: any): Row | undefined {
  if (type === 'payment.received') return record(c, p);
  if (type === 'payment.withdraw') return withdraw(c, p);
}

function record(c: Context, p: any): Row {
  requireRole(c, []);
  const invoice = find(c.s, 'invoices', p.invoiceId); fresh(invoice, p.version);
  if (invoice.status !== 'authorized') fail('PAYMENT_BALANCE', 'Record a payment against an authorized invoice.');
  // A customer who has an open card checkout could otherwise pay twice.
  requireNoCollection(c.s, invoice.id);
  if (!methods.includes(p.method)) fail('PAYMENT_METHOD', 'Choose bank transfer, check, cash or other.');
  const reference = text(p.reference, 'Bank line, check number or receipt');
  const receivedOn = isoDay(p.receivedOn, 'Date the money arrived');
  if (receivedOn > latestToday(c.now)) fail('PAYMENT_DATE', 'Record a payment once the money has arrived.');
  if (typeof p.amount !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(p.amount) || amount(p.amount) <= 0n) fail('PAYMENT_AMOUNT', 'Enter the amount that arrived, for example 528.00.');
  const value = amount(p.amount), balance = amount(nativeBalance(c.s, invoice.id));
  if (value > balance) fail('PAYMENT_AMOUNT', `Only ${invoice.currency} ${money(balance).slice(0, -10)} is open on ${invoice.reference}. Record that much here and the rest against the customer's other invoices.`);
  if (records(c.s, 'invoicePayments').some(r => r.invoiceId === invoice.id && r.status === 'succeeded' && r.provider === 'recorded' && r.receivedOn === receivedOn && amount(r.amount) === value && r.reference.toLowerCase() === reference.toLowerCase()))
    fail('PAYMENT_DUPLICATE', `This payment is already recorded on ${invoice.reference}.`);
  const payment = append(c, 'invoicePayments', { invoiceId: invoice.id, customerId: invoice.customerId, provider: 'recorded', paymentMethod: p.method, reference, receivedOn, status: 'succeeded', amount: money(value), currency: invoice.currency, paidAt: `${receivedOn}T00:00:00.000Z`, recordedBy: c.actor.id, ledger: { status: 'pending-external-reconciliation', entry: 'automatic' } });
  invoice.version++;
  if (value === balance) expireLinks(c, invoice.id, 'paid');
  return payment;
}

/** A mistaken entry stays readable with its reason and no longer counts. */
function withdraw(c: Context, p: any): Row {
  requireRole(c, []);
  const payment = find(c.s, 'invoicePayments', p.paymentId); fresh(payment, p.version);
  if (payment.provider !== 'recorded') fail('PAYMENT_PROVIDER', 'A Stripe payment is corrected in Stripe, not here.');
  if (payment.status !== 'succeeded') fail('PAYMENT_STATE', 'This payment entry is already withdrawn.');
  Object.assign(payment, { status: 'withdrawn', withdrawnAt: c.now, withdrawnBy: c.actor.id, withdrawReason: text(p.reason) });
  payment.version++;
  find(c.s, 'invoices', payment.invoiceId).version++;
  return payment;
}
