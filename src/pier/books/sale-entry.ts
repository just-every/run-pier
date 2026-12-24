import type { Row, State } from '../model';
import { enteredFromStall } from './stall-sales';

export type SaleEntry = { enteredBy: 'pier' | 'stall-export' | null; status: 'waiting' | 'sent' | 'posted' | 'export' | 'person'; correctable: boolean };

/** Who enters this shop sale in the books, how far it is, and whether the shop may still correct what was paid. */
export function saleEntry(s: State, order: Row): SaleEntry {
  const jobs = s.bookJobs.filter(j => j.kind === 'invoice' && j.sourceKind === 'order' && j.sourceId === order.id), sent = jobs.filter(j => j.attempted);
  const connection = s.bookConnections.find(r => r.enabled), left = Boolean(connection && enteredFromStall(s, connection, order, ''));
  // Written by hand in Pier, or decided in the review queue: a person has taken this sale over.
  const person = s.invoices.some(i => i.orderId === order.id) || jobs.some(j => j.resolvedBy);
  const handedOver = left && jobs.some(j => j.enteredBy === 'stall');
  return {
    enteredBy: !connection && !jobs.length ? null : left ? 'stall-export' : 'pier',
    status: sent.length ? sent.every(j => ['posted', 'reconciled'].includes(j.status)) ? 'posted' : 'sent' : person ? 'person' : handedOver ? 'export' : 'waiting',
    correctable: !sent.length && !person && !(handedOver && order.outsideSale?.amounts),
  };
}
