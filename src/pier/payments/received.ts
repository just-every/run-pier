import { fail, fresh, text, type Context, type Row } from '../model';
import { amount, CENT, money } from '../money';
import { isoDay } from '../sales-quotes';
import { append, expireLinks, find, nativeBalance, records, requireNoCollection } from '../invoices/state';
import { receivedMethods } from './received-methods';

/** Money an owner saw arrive outside a connected provider: bank transfer, check or cash. */
export function receivePayment(c: Context, p: any): Row {
  const invoice = find(c.s, 'invoices', p.invoiceId); fresh(invoice, p.version);
  if (invoice.status !== 'authorized') fail('PAYMENT_BALANCE', 'Only an authorized invoice can receive a payment.');
  requireNoCollection(c.s, invoice.id);
  const method = Object.hasOwn(receivedMethods, String(p.method)) ? String(p.method) : fail('PAYMENT_METHOD', 'Choose bank transfer, check, cash or another way the money arrived.');
  const receivedOn = isoDay(p.receivedOn, 'Date received');
  if (receivedOn > c.now.slice(0, 10)) fail('PAYMENT_DATE', 'Record a payment on or after the day it arrived.');
  const reference = text(p.reference, 'Payment reference');
  const value = typeof p.amount === 'string' && /^\d{1,10}(\.\d{1,2})?$/.test(p.amount) ? amount(p.amount) : fail('PAYMENT_AMOUNT', 'Enter the amount received with at most two decimal places.');
  if (value <= 0n || value % CENT || value > amount(nativeBalance(c.s, invoice.id)))
    fail('PAYMENT_AMOUNT', 'A payment must be positive and no more than the invoice’s open balance. Record the rest of a combined transfer on the other invoices it pays.');
  if (records(c.s, 'invoicePayments').some(r => r.invoiceId === invoice.id && r.provider === 'received' && r.status === 'succeeded' && r.reference === reference && r.receivedOn === receivedOn))
    fail('PAYMENT_DUPLICATE', 'This payment reference and date are already recorded on this invoice.');
  const payment = append(c, 'invoicePayments', {
    invoiceId: invoice.id, customerId: invoice.customerId, provider: 'received', paymentMethod: method, reference, receivedOn,
    status: 'succeeded', amount: money(value), currency: invoice.currency, paidAt: c.now, recordedBy: c.actor.id,
    ledger: { status: 'pending-external-reconciliation' },
  });
  invoice.version++;
  // A link shows and collects one balance; part payment leaves it valid for the remainder.
  if (amount(nativeBalance(c.s, invoice.id)) <= 0n) expireLinks(c, invoice.id, 'paid');
  return payment;
}

/** The original entry stays; only its effect on the balance is taken back. */
export function reversePayment(c: Context, p: any): Row {
  const payment = find(c.s, 'invoicePayments', p.paymentId); fresh(payment, p.version);
  if (payment.provider !== 'received') fail('PAYMENT_PROVIDER', 'A provider payment is corrected with the provider, not by hand.');
  if (payment.status !== 'succeeded') fail('PAYMENT_STATE', 'This payment is already reversed.');
  const invoice = find(c.s, 'invoices', payment.invoiceId);
  requireNoCollection(c.s, invoice.id);
  Object.assign(payment, { status: 'reversed', reversalReason: text(p.reason, 'Reversal reason'), reversedAt: c.now, reversedBy: c.actor.id, version: payment.version + 1 });
  invoice.version++;
  return payment;
}
