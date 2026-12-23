import { invoiceTerms } from '../invoices/terms';
import type { Row } from '../model';

/** The due date from the terms agreed with this customer in Pier. Without
 * agreed terms nothing is sent, and the bookkeeping system's own default holds. */
export function agreedDueDate(customer: Row, date: string, total: bigint): { dueDate?: string } {
  const terms = customer.paymentTerms;
  if (!terms?.kind) return {};
  const early = terms.kind === 'earlyDiscount' ? { discountPercent: terms.discountPercent ?? terms.earlyDiscount?.percent } : {};
  return { dueDate: invoiceTerms({ ...terms, ...early }, date, total).dueDate };
}
