import { Problem, type Actor, type Row, type State } from '../model'

const find = (rows: Row[], id?: string) => rows.find(row => row.id === id)

/** What a person calls the record behind an accounting document: its invoice, credit note, order or parcel. */
function named(s: State, job: Row): string | null {
  const parcel = (id?: string) => { const sent = find(s.shipments, id); return sent && `${find(s.orders, sent.orderId)?.reference} · parcel ${sent.reference}` }
  if (job.sourceKind === 'invoice') return find(s.invoices, job.sourceId)?.reference ?? null
  if (job.sourceKind === 'invoiceCredit') return find(s.invoiceCredits, job.sourceId)?.reference ?? null
  if (job.sourceKind === 'invoicePayment') { const paid = find(s.invoicePayments, job.sourceId); return paid ? `payment on ${find(s.invoices, paid.invoiceId)?.reference}` : null }
  if (job.sourceKind === 'shipment') return parcel(job.sourceId) ?? null
  if (job.sourceKind === 'order') return parcel(String(job.key).split(':')[1]) ?? find(s.orders, job.sourceId)?.reference ?? null
  if (job.sourceKind === 'return') { const sent = parcel(find(s.returns, job.sourceId)?.shipmentId); return sent ? `return of ${sent}` : null }
  if (job.sourceKind === 'supplierBill') return find(s.supplierBills, job.sourceId)?.reference ?? null
  if (job.sourceKind === 'receipt') return find(s.receipts, job.sourceId)?.supplierReference ?? null
  return null
}

const open = ['pending', 'review', 'uncertain']
/** Item cards and stock values are evidence, not entries. A stock value that differs from the ledger's is worth telling. */
const entry = (job: Row) => job.kind !== 'item' && (job.kind !== 'valuation' || job.key === 'inventory-reconciliation' && job.status === 'review')

/** What the ledger does not hold yet, and why. Reading only: what enters the books stays the owner's decision. */
export function missingFromBooks(s: State, actor: Actor) {
  if (actor.role !== 'owner') throw new Problem('FORBIDDEN', 'Only an owner sees the books in Pier, and this agent acts for someone who is not one.', null, 403)
  const books = s.bookConnections.find(row => row.enabled), jobs = s.bookJobs.filter(entry), missing = jobs.filter(job => open.includes(job.status))
  const count = (status: string) => jobs.filter(job => job.status === status).length
  return {
    version: s.version, connected: !!books, lastCheckedAt: books?.lastSync ?? null, problem: books ? books.problem ?? null : 'Pantry is not connected, so Pier enters nothing in the books. The owner connects it in Books settings.',
    counts: { inBooks: count('posted') + count('reconciled'), waitingToBeSent: count('pending'), needsReview: count('review'), outcomeUnknown: count('uncertain'), skipped: count('skipped') },
    missingCount: missing.length,
    missing: missing.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, 200).map(job => ({
      id: job.id, reference: job.reference, document: named(s, job), kind: job.kind, total: job.total ?? null, currency: job.currency, status: job.status,
      reason: job.reason || null, fix: job.reason ? job.fix || null : null, asksOwner: ['owner', 'older'].includes(job.wait),
    })),
  }
}
