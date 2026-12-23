import { decimal, fail, format, type Context, type Row } from './model';
import { invoiceTerms } from './invoices/terms';
import { saveCreditPolicy } from './customers/credit';

export const customerTermFields = ['email', 'contact', 'phone', 'address1', 'address2', 'city', 'state', 'postalCode', 'country', 'paymentTerms', 'creditLimit'];
const known: Record<string, string> = { net15: 'net15', net30: 'net30', net60: 'net60', duereceipt: 'dueReceipt', dueonreceipt: 'dueReceipt', eom: 'eom', endofmonth: 'eom' };

/** Terms and limits decide who is billed when. An unknown value is refused, never replaced by a default. */
export function customerTerms(payload: Record<string, string>) {
  for (const field of customerTermFields) {
    if (payload[field]?.trim()) payload[field] = payload[field].trim();
    else delete payload[field];
  }
  if (payload.email && !/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(payload.email)) fail('EMAIL', `“${payload.email}” is not one valid email address. Correct it in the source, or leave it blank and add it in Pier.`);
  if (payload.paymentTerms) {
    const terms = known[payload.paymentTerms.toLowerCase().replace(/[^a-z0-9]/g, '')];
    if (!terms) fail('INVOICE_TERMS', `Pier has no payment terms “${payload.paymentTerms}”. It has due on receipt, Net 15, Net 30, Net 60 and end of month. Correct the source, or leave the terms unmapped and set them in Pier.`);
    payload.paymentTerms = terms;
  }
  if (payload.creditLimit !== undefined) {
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(payload.creditLimit)) fail('CREDIT_POLICY', `Credit limit “${payload.creditLimit}” is not a plain USD amount. Correct the source, or leave the limit unmapped and set it in Pier.`);
    payload.creditLimit = format(decimal(payload.creditLimit));
  }
}

/** Only what the source states changes; an empty cell leaves the customer as reviewed in Pier. */
export function applyCustomerTerms(c: Context, customer: Row, p: Record<string, string>) {
  const contact = [p.contact, p.phone].filter(Boolean).join(', ');
  const address = [p.address1, p.address2, p.city, [p.state, p.postalCode].filter(Boolean).join(' '), p.country].filter(Boolean).join(', ');
  if (contact) customer.contacts = [...new Set([...(customer.contacts ?? []), contact])];
  if (address) customer.addresses = [...new Set([...(customer.addresses ?? []), address])];
  if (p.paymentTerms) customer.paymentTerms = invoiceTerms(p.paymentTerms, c.now.slice(0, 10), 0n).terms;
  if (contact || address || p.paymentTerms) customer.profileReason = 'Reviewed move-in';
  if (p.creditLimit !== undefined) saveCreditPolicy(c, customer, { creditLimit: p.creditLimit, holdOverdue: customer.creditPolicy?.holdOverdue ?? false, reason: 'Reviewed move-in credit limit' });
}
