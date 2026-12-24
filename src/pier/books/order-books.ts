import type { Row, State } from '../model';
import { amount, money } from '../money';

/** What Pantry holds for one order: its invoices, whoever wrote them, with their credits and balance. */
export function orderBooks(s: State, orderId: string) {
  const written = new Set(s.invoices.filter(i => i.orderId === orderId).map(i => i.id));
  const shipped = new Set(s.shipments.filter(sh => sh.orderId === orderId).map(sh => sh.id));
  const credits = new Set([
    ...s.returns.filter(r => shipped.has(r.shipmentId)), ...s.customerCredits.filter(r => r.orderId === orderId), ...s.invoiceCredits.filter(r => written.has(r.invoiceId)),
  ].map(r => r.id));
  const sent = s.bookJobs.filter(j => j.status !== 'skipped' && !j.wait);
  const invoices = sent.filter(j => j.kind === 'invoice' && (j.sourceKind === 'order' && j.sourceId === orderId || j.sourceKind === 'invoice' && written.has(j.sourceId)));
  if (!invoices.length) return null;
  const credited = sent.filter(j => j.kind === 'credit' && (credits.has(j.sourceId) || j.sourceKind === 'order' && j.sourceId === orderId || j.sourceKind === 'invoice' && written.has(j.sourceId)));
  const total = (rows: Row[], field: string) => money(rows.reduce((n, j) => n + amount(j[field] ?? '0.00'), 0n));
  return {
    invoiceIds: invoices.map(j => j.remoteId).filter(Boolean), creditIds: credited.map(j => j.remoteId).filter(Boolean),
    credited: total(credited.filter(j => ['posted', 'reconciled'].includes(j.status)), 'total'), paid: total(invoices, 'paid'),
    open: invoices.every(j => j.open !== null && j.open !== undefined) ? total(invoices, 'open') : null,
    status: invoices.every(j => j.status === 'reconciled') ? 'reconciled' : 'open',
  };
}
